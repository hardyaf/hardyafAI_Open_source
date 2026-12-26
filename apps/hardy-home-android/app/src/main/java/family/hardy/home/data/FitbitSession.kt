package family.hardy.home.data

import android.content.SharedPreferences
import family.hardy.home.model.FitbitState
import family.hardy.home.model.HouseholdUiState
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import org.json.JSONObject
import java.util.UUID

/** Projection and retry identity for the existing self-scoped Fitbit controller. */
internal class FitbitSession(
    private val scope: CoroutineScope,
    private val state: MutableStateFlow<HouseholdUiState>,
    private val preferences: SharedPreferences,
    private val device: () -> String?,
    private val request: suspend (String, JSONObject?) -> JSONObject,
) {
    private var polling: Job? = null
    private var operation: Job? = null
    private var generation = 0
    private val statusRevision = java.util.concurrent.atomic.AtomicLong()
    fun connect() {
        if (polling?.isActive == true || device() == null) return
        polling = scope.launch {
            while (isActive && device() != null) {
                refreshNow()
                delay(if (state.value.fitbit.phase in setOf("starting", "running", "stopping")) 5_000 else 30_000)
            }
        }
    }
    fun refresh() { scope.launch { refreshNow() } }
    private fun projection(value: JSONObject, previous: FitbitState) = previous.copy(
        available = true, phase = value.optString("phase", "unavailable"), proximity = value.optString("proximityHint"),
        dataConnection = value.optString("dataConnection"),
        endsAt = value.optString("endsAt").takeUnless { it == "null" }.orEmpty(), notice = "",
    )
    private suspend fun refreshNow() {
        val id = device() ?: return
        val ticket = generation
        val revision = statusRevision.incrementAndGet()
        try {
            val value = request("GET", null).getJSONObject("fitbit")
            if (id == device() && ticket == generation && revision == statusRevision.get()) state.update { it.copy(fitbit = projection(value, it.fitbit)) }
        } catch (error: CancellationException) { throw error }
        catch (error: Exception) {
            if (id == device() && ticket == generation && revision == statusRevision.get()) state.update { current ->
                if (error is HouseholdRequestException && error.status in setOf(401, 403, 404)) current.copy(fitbit = FitbitState())
                else current.copy(fitbit = current.fitbit.copy(notice = "Could not check your Fitbit connection. Try again."))
            }
        }
    }
    fun control(start: Boolean) {
        val id = device() ?: return
        if (!state.value.fitbit.available || operation?.isActive == true) return
        val ticket = generation
        operation = scope.launch {
            val method = if (start) "POST" else "DELETE"
            statusRevision.incrementAndGet()
            val key = "fitbit:$id:$method"
            if (preferences.getString("fitbit:$id:method", null) != method) preferences.edit().remove("fitbit:$id:POST").remove("fitbit:$id:DELETE").putString("fitbit:$id:method", method).commit()
            val operationId = preferences.getString(key, null) ?: ("fitbit-" + UUID.randomUUID()).also {
                check(preferences.edit().putString(key, it).commit())
            }
            state.update { it.copy(fitbit = it.fitbit.copy(busy = true, notice = "")) }
            try {
                val value = request(method, JSONObject().put("operationId", operationId)).getJSONObject("fitbit")
                if (id == device() && ticket == generation) {
                    statusRevision.incrementAndGet()
                    preferences.edit().remove(key).remove("fitbit:$id:method").commit()
                    state.update { it.copy(fitbit = projection(value, it.fitbit)) }
                }
            } catch (error: CancellationException) { throw error }
            catch (error: Exception) {
                if (id == device() && ticket == generation) {
                    statusRevision.incrementAndGet()
                    val code = (error as? HouseholdRequestException)?.code.orEmpty()
                    if (error is HouseholdRequestException && (error.status in setOf(400, 401, 403, 404, 409) || code in setOf("fitbit_operation_unconfirmed", "fitbit_radio_unavailable", "fitbit_not_installed"))) preferences.edit().remove(key).commit()
                    val notice = when (code) {
                        "fitbit_radio_busy" -> "Another Fitbit is syncing. Try again when it finishes."
                        "fitbit_operation_unconfirmed" -> "Checking the earlier request. Refresh its status before trying again."
                        "fitbit_radio_unavailable", "fitbit_not_installed" -> "Your Fitbit connection needs help. Ask an adult to check it."
                        else -> "The request is unconfirmed. Retrying uses the same request."
                    }
                    state.update { it.copy(fitbit = it.fitbit.copy(notice = notice)) }
                }
            } finally {
                if (id == device() && ticket == generation) state.update { it.copy(fitbit = it.fitbit.copy(busy = false)) }
                scope.launch { delay(2_000); if (id == device() && ticket == generation) refreshNow() }
            }
        }
    }
    fun disconnect() {
        generation++
        polling?.cancel(); polling = null
        operation?.cancel(); operation = null
        state.update { it.copy(fitbit = FitbitState()) }
    }
}
