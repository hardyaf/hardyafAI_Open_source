package family.hardy.home

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import family.hardy.home.data.DeviceIdentityStore
import family.hardy.home.data.HouseholdRequestException
import family.hardy.home.data.SignedHouseholdTransport
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/** A visible connection to the household server; no model or scheduler runs on the phone. */
class ReminderService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var listening = false
    override fun onBind(intent: Intent?): IBinder? = null
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == STOP) {
            stopSelf()
            return START_NOT_STICKY
        }
        val identity = DeviceIdentityStore(this)
        if (!identity.isEnrolled || !allowed(this)) { stopSelf(); return START_NOT_STICKY }
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(CONNECTION, "Jarvis connection", NotificationManager.IMPORTANCE_LOW))
        manager.createNotificationChannel(NotificationChannel(ALERTS, "Jarvis reminders", NotificationManager.IMPORTANCE_HIGH).apply { enableVibration(true) })
        val ongoing = connectionNotification("Listening for Jarvis reminders")
        if (Build.VERSION.SDK_INT >= 34) startForeground(ONGOING_ID, ongoing, ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING)
        else startForeground(ONGOING_ID, ongoing)
        if (!listening) {
            listening = true
            scope.launch {
                val preferences = getSharedPreferences(PREFS, MODE_PRIVATE)
                val owner = identity.enrollmentServerUrl + "|" + identity.deviceId
                val routeObserver = identity.homeReachable?.let { route -> launch { route.collect {} } }
                val cursorKey = "cursor:" + owner
                val transport = SignedHouseholdTransport(identity)
                var retryMs = 2_000L
                while (isActive && identity.isEnrolled && owner == identity.enrollmentServerUrl + "|" + identity.deviceId) {
                    try {
                        if (!allowed(this@ReminderService)) break
                        val cursor = if (preferences.contains(cursorKey)) preferences.getLong(cursorKey, 0L) else null
                        val path = "/v1/notifications" + (cursor?.let { "?after=$it&wait=25" } ?: "")
                        val result = transport.request("GET", path).requireSuccess().json()
                        val notices = result.getJSONArray("notifications")
                        for (index in 0 until notices.length()) {
                            val notice = notices.getJSONObject(index)
                            if (!allowed(this@ReminderService)) throw SecurityException("notifications_disabled")
                            val open = PendingIntent.getActivity(this@ReminderService, notice.getString("id").hashCode(),
                                packageManager.getLaunchIntentForPackage(packageName)!!
                                    .putExtra("reminder_conversation", notice.getString("conversationId"))
                                    .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
                                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
                            val preview = notice.getString("preview")
                            manager.notify(notice.getString("id"), 1, Notification.Builder(this@ReminderService, ALERTS)
                                .setSmallIcon(R.drawable.ic_hardy_home).setContentTitle("Jarvis · " + notice.getString("title"))
                                .setContentText(preview).setStyle(Notification.BigTextStyle().bigText(preview))
                                .setVisibility(Notification.VISIBILITY_PRIVATE).setAutoCancel(true).setOnlyAlertOnce(true)
                                .setContentIntent(open).build())
                            preferences.edit().putLong(cursorKey, notice.getLong("sequence")).commit()
                        }
                        preferences.edit().putLong(cursorKey, result.getLong("cursor")).commit()
                        retryMs = 2_000L
                        manager.notify(ONGOING_ID, connectionNotification("Listening for Jarvis reminders"))
                    } catch (error: kotlinx.coroutines.CancellationException) { throw error
                    } catch (error: SecurityException) { break
                    } catch (error: HouseholdRequestException) {
                        if (error.status in setOf(401,403)) break
                        delay(retryMs); retryMs = (retryMs * 2).coerceAtMost(60_000L)
                    } catch (_: Exception) {
                        manager.notify(ONGOING_ID, connectionNotification("Waiting for the home connection"))
                        delay(retryMs); retryMs = (retryMs * 2).coerceAtMost(60_000L)
                    }
                }
                routeObserver?.cancel()
                stopSelf()
            }
        }
        return START_STICKY
    }
    private fun connectionNotification(text: String): Notification {
        val stop = PendingIntent.getService(this, 0, Intent(this, ReminderService::class.java).setAction(STOP), PendingIntent.FLAG_IMMUTABLE)
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(this, CONNECTION).setSmallIcon(R.drawable.ic_hardy_home).setContentTitle("Jarvis reminders")
            .setContentText(text).setOngoing(true).setOnlyAlertOnce(true).setContentIntent(open)
            .addAction(Notification.Action.Builder(null, "Pause", stop).build()).build()
    }
    override fun onDestroy() { scope.cancel(); super.onDestroy() }
    companion object {
        private const val PREFS = "hardy_home_reminders"
        private const val CONNECTION = "jarvis_connection"
        private const val ALERTS = "jarvis_reminders"
        private const val STOP = "family.hardy.home.PAUSE_REMINDERS"
        private const val ONGOING_ID = 4301
        fun allowed(context: Context) = (Build.VERSION.SDK_INT < 33 || context.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) &&
            context.getSystemService(NotificationManager::class.java).areNotificationsEnabled()
        fun start(context: Context) {
            if (allowed(context) && DeviceIdentityStore(context).isEnrolled && context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean("enabled", true))
                context.startForegroundService(Intent(context, ReminderService::class.java))
        }
    }
}
