package com.tchat.reader

import com.tchat.stream.TwitchChatHistory
import com.tchat.stream.VkChatHistory
import com.tchat.stream.isCurrentStreamDonation
import com.tchat.stream.parseTwitchHistory
import java.io.IOException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class ReconnectTest {
    private fun vkPage(newest: Long, hidden: Set<Long> = emptySet()): String {
        val rows = (newest downTo maxOf(1L, newest - 29)).joinToString(",") { id ->
            """{"id":$id,"author":{"nick":"viewer"},"isDeleted":${id in hidden},"data":[{"type":"text","content":"$id"}]}"""
        }
        return """{"data":[$rows]}"""
    }

    @Test fun interruptedMultiPageGapRetriesFromLastCompletedPage() = runBlocking {
        val history = VkChatHistory()
        history.refresh { vkPage(10) }
        val failed = runCatching {
            history.refresh { cursor -> if (cursor == null) vkPage(87) else throw IOException("offline") }
        }
        assertTrue(failed.exceptionOrNull() is IOException)
        assertEquals(10L, history.latestId)
        val requests = mutableListOf<Long?>()
        val recovered = history.refresh { cursor -> requests.add(cursor); vkPage(cursor ?: 87, setOf(7, 33)) }
        assertEquals(listOf(null, 58L, 29L), requests)
        assertEquals((87L downTo 1L).filter { it != 7L && it != 33L }, recovered.map { it.id })
        val next = history.refresh { cursor -> assertNull(cursor); vkPage(88) }
        assertEquals(listOf(88L) + recovered.map { it.id }, next.map { it.id })
    }

    @Test fun inclusiveCursorCannotLoopIfServerReturnsSamePage() = runBlocking {
        val history = VkChatHistory()
        history.refresh { vkPage(1) }
        var calls = 0
        history.refresh { assertTrue(++calls <= 2); vkPage(100) }
        assertEquals(100L, history.latestId)
        assertEquals(2, calls)
    }

    @Test fun twitchHistoryUsesSameIdsAsIrcAndKeepsOneWordMessages() {
        val page = """{"messages":[
            "@id=old;tmi-sent-ts=4999 :sam!sam PRIVMSG #channel :old",
            "@id=b;tmi-sent-ts=5010 :sam!sam PRIVMSG #channel :two words",
            "@id=a;tmi-sent-ts=5000 :sam!sam PRIVMSG #channel one"
        ]}"""
        val messages = parseTwitchHistory(page, 5000)
        assertEquals(listOf("twitch:a", "twitch:b"), messages.map { it.key })
        assertEquals(listOf("one", "two words"), messages.map { it.text })
        val history = TwitchChatHistory()
        assertEquals(listOf(messages.last()), history.unseen(listOf(messages.last())))
        assertEquals(listOf(messages.first()), history.unseen(messages))
        assertTrue(history.unseen(messages).isEmpty())
    }

    @Test fun onlyRecentDonationsFromThisBroadcastCanPlay() {
        val start = 1_000_000L
        val now = start + 20_000L
        assertFalse(isCurrentStreamDonation(start, 0, now))
        assertFalse(isCurrentStreamDonation(start - 1, start, now))
        assertFalse(isCurrentStreamDonation(0, start, now))
        assertTrue(isCurrentStreamDonation(start + 1, start, now))
        assertTrue(isCurrentStreamDonation(start, start, start + 120_000))
        assertFalse(isCurrentStreamDonation(start, start, start + 120_001))
        assertFalse(isCurrentStreamDonation(now + 6_000, start, now))
    }
}
