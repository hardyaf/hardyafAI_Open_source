package family.hardy.home.data

import org.junit.Assert.*
import org.junit.Test

class HouseholdRoutesTest {
    private val local = "https://192.168.1.127:8443"
    private val legacy = "http://192.168.1.127:4317"
    private val remote = "https://home.example.org"
    private val routes = HouseholdRoutes(remote, "$local,$legacy")

    @Test fun existingAndNewFamilyPhonesPreferVerifiedLocalHttps() {
        assertEquals(local, routes.enrollmentOrigin(legacy))
        assertEquals(remote, routes.enrollmentOrigin(remote))
        for (saved in listOf(local, legacy, remote)) {
            assertEquals(local, routes.address(saved, true, false, true))
            assertEquals(remote, routes.address(saved, true, false, false))
            assertEquals(remote, routes.address(saved, true, true, true))
            assertEquals(saved, routes.address(saved, false, false, true))
        }
    }

    @Test fun otherHouseholdsAndUnconfiguredBuildsKeepTheirOwnAddress() {
        for (saved in listOf("https://other.example.org", "$local/another", "$local.evil.test", "")) {
            assertFalse(routes.supports(saved))
            assertEquals(saved, routes.address(saved, true, false, true))
        }
        for (invalid in listOf("", "http://remote.test", "https://user@remote.test", "https://remote.test/path")) {
            assertFalse(HouseholdRoutes(invalid, local).supports(local))
            assertFalse(HouseholdRoutes(remote, invalid).supports(invalid))
        }
    }
}
