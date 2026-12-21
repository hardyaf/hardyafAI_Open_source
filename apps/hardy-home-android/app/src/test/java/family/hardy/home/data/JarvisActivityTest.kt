package family.hardy.home.data

import family.hardy.home.model.JarvisActivity
import org.junit.Assert.assertEquals
import org.junit.Test

class JarvisActivityTest {
    @Test fun schedulerCountsDistinguishWorkFromQueuedAndRecoveringRequests() {
        assertEquals(JarvisActivity.Idle, JarvisActivity.fromCounts(0, 0, 0))
        assertEquals(JarvisActivity.Queued, JarvisActivity.fromCounts(0, 1, 0))
        assertEquals(JarvisActivity.Working, JarvisActivity.fromCounts(1, 2, 0))
        assertEquals(JarvisActivity.Recovering, JarvisActivity.fromCounts(1, 0, 1))
        assertEquals(JarvisActivity.Working, JarvisActivity.fromCounts(2, 0, 1))
        assertEquals(JarvisActivity.Unavailable, JarvisActivity.fromCounts(-1, 0, 0))
        assertEquals(JarvisActivity.Unavailable, JarvisActivity.fromCounts(0, 0, 1))
    }
}
