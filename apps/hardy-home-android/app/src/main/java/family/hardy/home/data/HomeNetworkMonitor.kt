package family.hardy.home.data

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import java.net.URL
import javax.net.ssl.HttpsURLConnection
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.transformLatest
import org.json.JSONObject

/** Probe over the chosen Wi-Fi network before sending signed traffic to the configured LAN address. */
@OptIn(ExperimentalCoroutinesApi::class)
internal class HomeNetworkMonitor private constructor(context: Context, private val lanOrigin: String) {
    private val manager = context.getSystemService(ConnectivityManager::class.java)
    private val networks = callbackFlow<Network?> {
        fun publish(network: Network?, caps: NetworkCapabilities?) {
            trySend(network?.takeIf { caps?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true })
        }
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) = publish(network, caps)
            override fun onLost(network: Network) {
                val current = manager.activeNetwork
                publish(current, manager.getNetworkCapabilities(current))
            }
        }
        manager.registerDefaultNetworkCallback(callback)
        val initial = manager.activeNetwork
        publish(initial, manager.getNetworkCapabilities(initial))
        awaitClose { manager.unregisterNetworkCallback(callback) }
    }

    val reachable = networks.distinctUntilChanged().transformLatest<Network?, Boolean?> { network ->
        if (network == null) {
            emit(false)
        } else {
            emit(null)
            while (true) {
                emit(verify(network))
                delay(60_000)
            }
        }
    }.stateIn(CoroutineScope(SupervisorJob() + Dispatchers.IO), SharingStarted.WhileSubscribed(5_000, 0), null)

    private fun verify(network: Network): Boolean = try {
        val connection = network.openConnection(URL("$lanOrigin/ready")) as HttpsURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.useCaches = false
            connection.connectTimeout = 1_500
            connection.readTimeout = 1_500
            connection.responseCode == 200 && connection.inputStream.bufferedReader().use {
                val body = CharArray(4096)
                val count = it.readBlock(body)
                count > 0 && JSONObject(String(body, 0, count)).optString("service") == "hardy-home-control"
            }
        } finally {
            connection.disconnect()
        }
    } catch (_: Exception) {
        false
    }

    private fun java.io.Reader.readBlock(buffer: CharArray): Int {
        var offset = 0
        while (offset < buffer.size) {
            val read = read(buffer, offset, buffer.size - offset)
            if (read < 0) return offset
            offset += read
        }
        return -1
    }

    companion object {
        private var instance: HomeNetworkMonitor? = null
        @Synchronized fun get(context: Context, lanOrigin: String): HomeNetworkMonitor =
            instance ?: HomeNetworkMonitor(context.applicationContext, lanOrigin).also { instance = it }
    }
}
