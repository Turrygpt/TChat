package com.tchat.reader

import android.app.Application
import android.content.Context
import android.net.Uri
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.tchat.stream.ChatFeedUpdates
import com.tchat.stream.ChatFilters
import com.tchat.stream.ChatKind
import com.tchat.stream.ChatResumeState
import com.tchat.stream.ChatMessage
import com.tchat.stream.ChatPlatform
import com.tchat.stream.DonationAccount
import com.tchat.stream.watchChatPlatform
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.isActive
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

internal enum class Source(val label: String, val platform: ChatPlatform? = null) {
    VK("VK Видео Live", ChatPlatform.VK),
    TWITCH("Twitch", ChatPlatform.TWITCH),
    YOUTUBE("YouTube", ChatPlatform.YOUTUBE),
    DONATION_ALERTS("DonationAlerts"),
    DONATE_PAY("DonatePay"),
    RUTUBE("Rutube"),
    TCHAT("TChat"),
}

internal const val HIGHLIGHT_DURATION_MS = 30_000L
internal val readerDonationReturnUri: Uri = Uri.parse("${BuildConfig.APPLICATION_ID}://donations/return")
internal data class ReaderChannel(val source: Source, val address: String = "")
internal data class FeedItem(val source: Source, val message: ChatMessage, val arrival: Long = 0, val highlightUntil: Long = 0,
    val channel: String = "")

internal class ReaderFeed(private val elapsed: () -> Long = android.os.SystemClock::elapsedRealtime,
    private val wallTime: () -> Long = System::currentTimeMillis) {
    private val pages = mutableStateMapOf<ReaderChannel, List<FeedItem>>()
    private val seenEvents = mutableMapOf<ReaderChannel, LinkedHashMap<String, Long>>()
    private val startedAt = wallTime()
    private var sequence = 0L
    private val newestFirst = compareByDescending<FeedItem> { it.message.timeMillis }.thenByDescending { it.arrival }
    val items by derivedStateOf { pages.values.flatten().sortedWith(newestFirst) }

    fun update(source: Source, batch: List<ChatMessage>, replace: Boolean, history: Boolean = false, channel: String = "") {
        val origin = ReaderChannel(source, channel)
        val previous = pages[origin].orEmpty().associateBy { it.message.key }
        val result = if (replace) mutableMapOf() else previous.toMutableMap()
        // History pages arrive newest first. Live action batches arrive in publication order.
        val distinct = batch.distinctBy(ChatMessage::key)
        val snapshot = replace || source == Source.DONATE_PAY || source == Source.DONATION_ALERTS
        val incoming = if (snapshot) distinct.asReversed() else distinct
        val firstSnapshot = snapshot && origin !in pages
        val seen = seenEvents.getOrPut(origin) { linkedMapOf() }
        for (message in incoming) {
            val old = previous[message.key]
            val highlight = when (message.kind) {
                ChatKind.DONATION, ChatKind.FOLLOW, ChatKind.SUBSCRIPTION, ChatKind.RAID -> seen.getOrPut(message.key) {
                    val fresh = !history && !firstSnapshot && (!snapshot || message.timeMillis == 0L || message.timeMillis >= startedAt - 1000)
                    if (fresh) elapsed() + HIGHLIGHT_DURATION_MS else 0L
                }
                else -> 0L
            }
            result[message.key] = FeedItem(source, message, old?.arrival ?: ++sequence, old?.highlightUntil ?: highlight, channel)
        }
        while (seen.size > 500) seen.remove(seen.keys.first())
        pages[origin] = result.values.sortedWith(newestFirst).take(200)
    }

    fun clear(source: Source, channel: String = "") {
        val origin = ReaderChannel(source, channel)
        pages.remove(origin)
        seenEvents.remove(origin)
    }
    fun clear() { pages.clear(); seenEvents.clear() }
}

internal data class ReaderSettings(
    val channels: Map<ChatPlatform, List<String>>,
    val donatePayKey: String,
    val twitchToken: String = "",
    val desktopUrl: String = "",
    val useDesktop: Boolean = false,
    val twitchHistory: Boolean = false,
)

internal class ReaderModel(application: Application) : AndroidViewModel(application) {
    private val prefs = application.getSharedPreferences("reader", Context.MODE_PRIVATE)
    private val saved = MutableStateFlow(ReaderSettings(
        ChatPlatform.entries.mapNotNull { platform ->
            val addresses = prefs.getString("${platform.name}Channels", null)?.lines()
                ?: listOfNotNull(prefs.getString(platform.name, null))
            addresses.mapNotNull(platform::normalize).distinct().takeIf { it.isNotEmpty() }?.let { platform to it }
        }.toMap(),
        prefs.getString("donatePayKey", "").orEmpty(),
        prefs.getString("twitchToken", "").orEmpty(),
        prefs.getString("desktopUrl", "").orEmpty(),
        prefs.getBoolean("useDesktop", false),
        prefs.getBoolean("twitchHistory", false),
    ))
    val settings = saved.asStateFlow()
    val feed = ReaderFeed()
    private val resume = mutableMapOf<ReaderChannel, ChatResumeState>()
    val updater = ReaderUpdater(application, viewModelScope)
    var fontSize by androidx.compose.runtime.mutableFloatStateOf(prefs.getFloat("fontSize", 16f).coerceIn(MIN_FONT, MAX_FONT))
        private set
    fun saveFont(value: Float) {
        fontSize = value.coerceIn(MIN_FONT, MAX_FONT)
        prefs.edit().putFloat("fontSize", fontSize).apply()
    }
    val notices = mutableStateMapOf<Source, String>()
    val viewers = mutableStateMapOf<Source, Long>()
    val channelNotices = mutableStateMapOf<ReaderChannel, String>()
    val channelViewers = mutableStateMapOf<ReaderChannel, Long>()
    var twitchEventNotice by mutableStateOf("")
        private set
    var filters by mutableStateOf(ChatFilters(
        kinds = prefs.getStringSet("chatHiddenKinds", null).orEmpty().toSet(),
        authors = prefs.getStringSet("chatHiddenAuthors", null).orEmpty().toSet(),
        messages = prefs.getStringSet("chatHiddenMessages", null).orEmpty().toSet(),
    ))
        private set
    val donationAlerts = DonationAccount(application, viewModelScope, returnUri = readerDonationReturnUri)
    val clientId: String get() = prefs.getString("donationClientId", null).orEmpty().ifBlank { BuildConfig.DONATION_CLIENT_ID }

    fun updateFilters(next: ChatFilters) {
        prefs.edit().putStringSet("chatHiddenKinds", next.kinds).putStringSet("chatHiddenAuthors", next.authors)
            .putStringSet("chatHiddenMessages", next.messages).apply()
        filters = next
    }

    fun save(next: ReaderSettings) {
        if (next == saved.value) return
        val edit = prefs.edit()
        if (next.useDesktop != saved.value.useDesktop || next.useDesktop && next.desktopUrl != saved.value.desktopUrl) {
            resume.clear()
            feed.clear()
            viewers.clear()
            notices.clear()
            channelViewers.clear()
            channelNotices.clear()
        }
        if (next.useDesktop != saved.value.useDesktop || next.twitchToken != saved.value.twitchToken ||
            next.channels[ChatPlatform.TWITCH]?.firstOrNull() != saved.value.channels[ChatPlatform.TWITCH]?.firstOrNull()) {
            twitchEventNotice = ""
        }
        edit.putBoolean("twitchHistory", next.twitchHistory)
        edit.putString("twitchToken", next.twitchToken).putString("desktopUrl", next.desktopUrl).putBoolean("useDesktop", next.useDesktop)
        for (source in Source.entries) {
            val platform = source.platform ?: continue
            val before = saved.value.channels[platform].orEmpty()
            val after = next.channels[platform].orEmpty()
            if (before != after) {
                edit.putString("${platform.name}Channels", after.joinToString("\n")).remove(platform.name)
                for (address in before - after.toSet()) {
                    val origin = ReaderChannel(source, address)
                    resume.remove(origin)
                    feed.clear(source, address)
                    channelNotices.remove(origin)
                    channelViewers.remove(origin)
                }
            }
        }
        if (saved.value.donatePayKey != next.donatePayKey) {
            edit.putString("donatePayKey", next.donatePayKey)
            feed.clear(Source.DONATE_PAY)
            notices.remove(Source.DONATE_PAY)
        }
        edit.apply()
        saved.value = next
    }

    fun authorize(clientId: String, openBrowser: (Uri) -> Unit) {
        prefs.edit().putString("donationClientId", clientId).apply()
        donationAlerts.authorize(clientId, openBrowser)
    }

    suspend fun watch() {
        settings.map { if (it.useDesktop) it.desktopUrl else null }.distinctUntilChanged().collectLatest { url ->
            if (url == null) {
                watchDirect()
            } else while (currentCoroutineContext().isActive) {
                notices[Source.TCHAT] = "Подключение…"
                try {
                    watchDesktop(url,
                        rows = { items, history -> items.groupBy(FeedItem::source).forEach { (source, batch) ->
                            feed.update(source, batch.map(FeedItem::message), replace = false, history = history)
                        } },
                        notice = {
                            if (it.isNotEmpty()) { notices.clear(); viewers.clear() }
                            notices[Source.TCHAT] = it
                        },
                        platforms = { states ->
                            notices.keys.filter { it != Source.TCHAT && it !in states }.forEach(notices::remove)
                            notices.putAll(states)
                        },
                        viewers = { counts -> viewers.clear(); viewers.putAll(counts) },
                    )
                } catch (_: java.io.IOException) {
                    notices[Source.TCHAT] = "Нет связи с TChat. Повторяем…"
                }
                delay(5000)
            }
        }
    }

    private suspend fun watchDirect() = coroutineScope {
        for (source in Source.entries) {
            val platform = source.platform ?: continue
            launch {
                val jobs = mutableMapOf<Pair<String, Boolean>, Job>()
                settings.map { config ->
                    if (config.useDesktop) emptySet() else config.channels[platform].orEmpty()
                        .map { it to (config.twitchHistory && platform == ChatPlatform.TWITCH) }.toSet()
                }.distinctUntilChanged().collect { channels ->
                    for (key in jobs.keys - channels) jobs.remove(key)?.cancel()
                    for ((address, historyEnabled) in channels - jobs.keys) {
                        jobs[address to historyEnabled] = launch {
                            watchChannel(source, platform, address, historyEnabled)
                        }
                    }
                }
            }
        }
        launch {
            settings.map { it.channels[ChatPlatform.TWITCH]?.firstOrNull() to it.twitchToken }.distinctUntilChanged().collectLatest { (channel, token) ->
                if (channel == null || token.isBlank()) return@collectLatest
                twitchEventNotice = "Подключение к событиям…"
                watchTwitchEvents(channel, token, message = {
                    if (!settings.value.useDesktop && settings.value.channels[ChatPlatform.TWITCH]?.firstOrNull() == channel && settings.value.twitchToken == token)
                        feed.update(Source.TWITCH, listOf(it), replace = false, channel = channel)
                }, notice = { twitchEventNotice = it })
            }
        }
        launch {
            settings.map { it.donatePayKey }.distinctUntilChanged().collectLatest { key ->
                if (key.isBlank()) return@collectLatest
                notices[Source.DONATE_PAY] = "Подключение…"
                watchDonatePay(key,
                    onPage = { if (settings.value.donatePayKey == key) feed.update(Source.DONATE_PAY, it, replace = false) },
                    notice = { if (settings.value.donatePayKey == key) notices[Source.DONATE_PAY] = it },
                )
            }
        }
        launch {
            donationAlerts.token.collectLatest { token ->
                if (token.isBlank()) {
                    feed.clear(Source.DONATION_ALERTS)
                    return@collectLatest
                }
                val savedPage = donationAlerts.chat.value
                if (savedPage.isNotEmpty()) feed.update(Source.DONATION_ALERTS, savedPage, false, history = true)
                var firstPage = savedPage.isEmpty()
                donationAlerts.monitor(token, onDonation = {}, onPage = { page ->
                    feed.update(Source.DONATION_ALERTS, page, false, history = firstPage)
                    firstPage = false
                })
            }
        }
    }

    private suspend fun watchChannel(source: Source, platform: ChatPlatform, address: String, historyEnabled: Boolean) {
        val origin = ReaderChannel(source, address)
        fun active(): Boolean {
            val config = settings.value
            return !config.useDesktop && address in config.channels[platform].orEmpty() &&
                historyEnabled == (config.twitchHistory && platform == ChatPlatform.TWITCH)
        }
        if (!active()) return
        channelNotices[origin] = "Подключение…"
        watchChatPlatform(platform, address, receiveMessages = true, economy = true,
            updates = ChatFeedUpdates(
                includeVkLikes = true,
                twitchHistory = historyEnabled,
                resume = resume.getOrPut(origin) { ChatResumeState() },
                messages = { batch, replace ->
                    if (active()) feed.update(source, batch, replace, channel = address)
                },
                history = { batch ->
                    if (active()) feed.update(source, batch, false, history = true, channel = address)
                },
                viewers = { count ->
                    if (active()) {
                        if (count == null) channelViewers.remove(origin) else channelViewers[origin] = count
                    }
                },
                notice = { if (active()) channelNotices[origin] = it },
            ),
        )
    }
}
