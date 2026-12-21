package family.hardy.home.data

import java.net.URI

internal class HouseholdRoutes(publicAddress: String, homeAddresses: String) {
    private val savedOrigins = homeAddresses.split(',').map { it.trim().trimEnd('/') }
    val local = secureOrigin(savedOrigins.first())
    val remote = secureOrigin(publicAddress.trim().trimEnd('/'))

    fun supports(saved: String) = local != null && remote != null && (saved == remote || saved in savedOrigins)

    fun enrollmentOrigin(saved: String): String = if (supports(saved) && saved != remote) requireNotNull(local) else saved

    fun address(saved: String, enrolled: Boolean, remoteOnly: Boolean, homeVerified: Boolean): String {
        if (!enrolled || !supports(saved)) return saved
        return requireNotNull(if (homeVerified && !remoteOnly) local else remote)
    }

    private fun secureOrigin(value: String): String? {
        val uri = runCatching { URI(value) }.getOrNull() ?: return null
        return value.takeIf { uri.scheme == "https" && uri.host != null && uri.rawPath.isNullOrEmpty() &&
            uri.rawUserInfo == null && uri.rawQuery == null && uri.rawFragment == null }
    }
}
