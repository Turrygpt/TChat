package com.tchat.reader

import com.tchat.stream.MobileChannel
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class MobileReleaseTest {
    @Test fun eachAppAcceptsOnlyItsOwnReleaseAndUsesAVersionedDownload() {
        for (channel in MobileChannel.entries) {
            val json = JSONObject().put("applicationId", channel.appId).put("versionCode", 2)
                .put("versionName", "2.0.1").put("size", 6000).put("sha256", "cd".repeat(32))
            val release = channel.parse(json.toString())
            assertEquals(2, release.code)
            assertTrue(release.apkUrl.endsWith("/versions/2.0.1/TChat-${channel.product}-2.0.1.apk"))
            val other = MobileChannel.entries.single { it != channel }
            assertTrue(runCatching { other.parse(json.toString()) }.isFailure)
            json.put("sha256", "")
            assertTrue(runCatching { channel.parse(json.toString()) }.isFailure)
        }
    }
}
