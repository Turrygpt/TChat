package com.tchat.stream

import org.json.JSONObject

private const val DISTRIBUTION = "https://raw.githubusercontent.com/Turrygpt/TChat/android-v2-downloads"

internal enum class MobileChannel(val appId: String, val product: String, val manifest: String) {
    READER("com.tchat.reader.v2", "Reader", "reader.json"),
    STREAM("com.tchat.stream.v2", "Stream", "stream.json");

    val manifestUrl get() = "$DISTRIBUTION/$manifest"

    fun parse(raw: String): MobileRelease {
        val json = JSONObject(raw)
        require(json.getString("applicationId") == appId)
        val version = json.getString("versionName")
        require(Regex("""[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}""").matches(version))
        val release = MobileRelease(json.getInt("versionCode"), version, json.getLong("size"),
            json.getString("sha256"), "$DISTRIBUTION/versions/$version/TChat-$product-$version.apk")
        require(release.code > 0 && release.bytes in 1L..(128L * 1024 * 1024))
        require(Regex("[a-f0-9]{64}").matches(release.sha256))
        return release
    }
}

internal data class MobileRelease(val code: Int, val name: String, val bytes: Long, val sha256: String, val apkUrl: String)
