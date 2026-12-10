package com.tchat.stream

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler

@Composable
internal fun TwitchHistorySetting(enabled: Boolean, onChange: (Boolean) -> Unit) {
    val links = LocalUriHandler.current
    Column {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Догружать чат Twitch после обрыва", Modifier.weight(1f))
            Switch(checked = enabled, onCheckedChange = onChange)
        }
        Text("Сервис Recent Messages получает имя канала и временно хранит публичный чат для восстановления истории.",
            style = MaterialTheme.typography.bodySmall)
        TextButton(onClick = { links.openUri("https://recent-messages.robotty.de/") }) { Text("О сервисе Recent Messages") }
    }
}
