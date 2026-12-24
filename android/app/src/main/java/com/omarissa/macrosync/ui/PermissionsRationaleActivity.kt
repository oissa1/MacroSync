package com.omarissa.macrosync.ui

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.omarissa.macrosync.ui.theme.MacroSyncTheme
import com.omarissa.macrosync.ui.theme.syncPrimaryButtonColors

class PermissionsRationaleActivity : ComponentActivity() {

    @OptIn(ExperimentalMaterial3Api::class)
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            MacroSyncTheme {
                Scaffold(
                    topBar = {
                        TopAppBar(title = { Text("MacroSync Privacy & Permissions") })
                    }
                ) { padding ->
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(padding)
                            .padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        Card(modifier = Modifier.fillMaxWidth()) {
                            Column(
                                modifier = Modifier.padding(16.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp)
                            ) {
                                Text(
                                    text = "How MacroSync uses Health Connect",
                                    style = MaterialTheme.typography.titleMedium
                                )
                                Text(
                                    text = "MacroSync reads your Nutrition and Weight records from Health Connect (including in the background every 15 minutes when enabled) and syncs them only to your own self-hosted MacroSync Cloudflare Worker URL.",
                                    style = MaterialTheme.typography.bodyMedium
                                )
                                Text(
                                    text = "MacroSync writes Nutrition and Weight records back into Health Connect only when you explicitly queue a meal or weigh-in from your connected MCP assistant.",
                                    style = MaterialTheme.typography.bodyMedium
                                )
                                Text(
                                    text = "No health data is sent to third parties, analytics services, or advertisers. Your Device Sync Token is stored encrypted on-device.",
                                    style = MaterialTheme.typography.bodyMedium
                                )
                            }
                        }

                        Spacer(modifier = Modifier.height(8.dp))

                        Button(
                            onClick = { finish() },
                            modifier = Modifier.fillMaxWidth(),
                            colors = syncPrimaryButtonColors()
                        ) {
                            Text("Close")
                        }
                    }
                }
            }
        }
    }
}
