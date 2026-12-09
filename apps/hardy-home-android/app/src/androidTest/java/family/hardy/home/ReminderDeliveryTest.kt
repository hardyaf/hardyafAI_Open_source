package family.hardy.home

import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.platform.app.InstrumentationRegistry
import family.hardy.home.data.DeviceIdentityStore
import org.json.JSONObject
import org.junit.Rule
import org.junit.Test
import org.junit.Assert.*
import java.net.HttpURLConnection
import java.net.URL

class ReminderDeliveryTest {
    @get:Rule val ui = createAndroidComposeRule<MainActivity>()
    private val service get() = requireNotNull(InstrumentationRegistry.getArguments().getString("serviceUrl"))
    private fun control(value: JSONObject) {
        val request = URL("$service/qa/control").openConnection() as HttpURLConnection
        request.requestMethod = "POST"; request.doOutput = true; request.setRequestProperty("Content-Type", "application/json")
        request.outputStream.use { it.write(value.toString().toByteArray()) }; assertEquals(200,request.responseCode); request.disconnect()
    }
    private fun awaitValue(message: String, check: () -> Boolean) {
        val until = System.currentTimeMillis() + 20_000
        while (System.currentTimeMillis() < until) { if (check()) return; Thread.sleep(100) }
        fail(message)
    }
    @Test fun reminderSurvivesBackgroundAndReconnectAndOpensOriginatingChat() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        if (!DeviceIdentityStore(context).isEnrolled) {
            ui.waitUntil(15_000) { ui.onAllNodesWithText("Household service address").fetchSemanticsNodes().isNotEmpty() }
            ui.onNodeWithText("Household service address").performTextReplacement(service)
            ui.onNodeWithText("One-time enrollment code").performTextInput("SYNTHETIC-OWNER")
            ui.activity.runOnUiThread { (ui.activity.getSystemService(Context.INPUT_METHOD_SERVICE) as android.view.inputmethod.InputMethodManager).hideSoftInputFromWindow(ui.activity.window.decorView.windowToken,0) }
            ui.onNodeWithText("Enroll this device").performClick()
        }
        ui.waitUntil(25_000) { ui.onAllNodesWithTag("context-selector").fetchSemanticsNodes().isNotEmpty() }
        ui.activity.runOnUiThread { ReminderService.start(ui.activity) }
        awaitValue("signed reminder listener did not connect") { JSONObject(URL("$service/qa/status").readText()).optInt("notificationReads") > 0 }
        val manager=context.getSystemService(NotificationManager::class.java)
        ui.activityRule.scenario.moveToState(androidx.lifecycle.Lifecycle.State.CREATED)
        control(JSONObject().put("notice",JSONObject().put("id","background-notice").put("conversationId","qa-two").put("preview","Synthetic scheduled reminder")))
        awaitValue("no background reminder notification") { manager.activeNotifications.any { it.tag=="background-notice" } }
        val alert=manager.activeNotifications.single { it.tag=="background-notice" }
        // A background test process cannot reliably launch an activity programmatically.
        ui.activityRule.scenario.moveToState(androidx.lifecycle.Lifecycle.State.RESUMED)
        alert.notification.contentIntent.send()
        ui.waitUntil(15_000) { ui.onAllNodesWithText("Synthetic scheduled reminder").fetchSemanticsNodes().isNotEmpty() }
        context.stopService(Intent(context,ReminderService::class.java))
        control(JSONObject().put("notice",JSONObject().put("id","offline-notice").put("conversationId","qa-two").put("preview","Caught up after reconnect")))
        ui.activity.runOnUiThread { ReminderService.start(ui.activity) }
        awaitValue("missed reminder was not recovered") { manager.activeNotifications.any { it.tag=="offline-notice" } }
        assertEquals(1,manager.activeNotifications.count { it.tag=="background-notice" })
        assertEquals(0,JSONObject(URL("$service/qa/status").readText()).getInt("invalidSignatures"))
    }
}
