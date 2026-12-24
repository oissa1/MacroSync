package com.omarissa.macrosync.ui

import android.app.Application
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.omarissa.macrosync.data.ExportFileImporter
import com.omarissa.macrosync.data.MacroFactorImportResult
import com.omarissa.macrosync.ui.theme.MacroSyncTheme
import com.omarissa.macrosync.ui.theme.syncPrimaryButtonColors
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

data class ShareImportUiState(
    val isUploading: Boolean = false,
    val result: MacroFactorImportResult? = null
)

class ShareImportViewModel(application: Application) : AndroidViewModel(application) {

    private val importer = ExportFileImporter(application.applicationContext)
    private val _uiState = MutableStateFlow(ShareImportUiState())
    val uiState: StateFlow<ShareImportUiState> = _uiState.asStateFlow()

    private var hasHandledInitialIntent = false
    private var uploadJob: Job? = null

    fun handleShareIntent(sharedUri: Uri?, mimeType: String?, isNewIntent: Boolean) {
        if (!isNewIntent && hasHandledInitialIntent) {
            return
        }
        hasHandledInitialIntent = true

        uploadJob?.cancel()
        if (sharedUri == null) {
            _uiState.value = ShareImportUiState(
                isUploading = false,
                result = MacroFactorImportResult(
                    ok = false,
                    filename = "",
                    error = "No export file was attached to the share intent."
                )
            )
            return
        }

        _uiState.value = ShareImportUiState(isUploading = true, result = null)
        uploadJob = viewModelScope.launch {
            val outcome = importer.importFromUri(sharedUri, fallbackMimeType = mimeType)
            _uiState.value = ShareImportUiState(isUploading = false, result = outcome)
        }
    }
}

class ShareImportActivity : ComponentActivity() {

    private val viewModel: ShareImportViewModel by lazy {
        ViewModelProvider(this)[ShareImportViewModel::class.java]
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        if (savedInstanceState == null) {
            viewModel.handleShareIntent(
                sharedUri = extractSharedUri(intent),
                mimeType = intent?.type,
                isNewIntent = false
            )
        }

        setContent {
            MacroSyncTheme {
                val state by viewModel.uiState.collectAsState()
                ShareImportScreen(
                    state = state,
                    onOpenApp = {
                        startActivity(
                            Intent(this, MainActivity::class.java).apply {
                                flags = Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
                            }
                        )
                        finish()
                    },
                    onDone = { finish() }
                )
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        viewModel.handleShareIntent(
            sharedUri = extractSharedUri(intent),
            mimeType = intent.type,
            isNewIntent = true
        )
    }

    private fun extractSharedUri(intent: Intent?): Uri? {
        if (intent?.action != Intent.ACTION_SEND) return null
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableExtra(Intent.EXTRA_STREAM)
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ShareImportScreen(
    state: ShareImportUiState,
    onOpenApp: () -> Unit,
    onDone: () -> Unit
) {
    Scaffold(
        topBar = {
            TopAppBar(title = { Text("MacroFactor Import") })
        }
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            if (state.isUploading) {
                Card(modifier = Modifier.fillMaxWidth()) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(24.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        CircularProgressIndicator()
                        Text(
                            text = "Uploading MacroFactor export…",
                            style = MaterialTheme.typography.titleMedium
                        )
                    }
                }
            } else {
                val outcome = state.result
                val isSuccess = outcome != null && outcome.ok && outcome.error.isNullOrBlank()
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    colors = CardDefaults.cardColors(
                        containerColor = if (isSuccess) {
                            MaterialTheme.colorScheme.primaryContainer
                        } else {
                            MaterialTheme.colorScheme.errorContainer
                        }
                    )
                ) {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Text(
                            text = if (isSuccess) {
                                if (outcome?.isFoodLogOnly() == true) "Food Log Imported" else "Import Complete"
                            } else {
                                "Import Failed"
                            },
                            style = MaterialTheme.typography.titleLarge,
                            fontWeight = FontWeight.SemiBold
                        )
                        if (!outcome?.filename.isNullOrBlank()) {
                            Text(
                                text = "File: ${outcome?.filename}",
                                style = MaterialTheme.typography.bodyMedium
                            )
                        }
                        if (outcome != null && outcome.ok && outcome.error.isNullOrBlank()) {
                            Spacer(modifier = Modifier.height(4.dp))
                            val rows = outcome.summaryRows()
                            if (rows.isNotEmpty()) {
                                rows.forEach { (label, value) ->
                                    ImportCountRow(label, value)
                                }
                            } else {
                                Text(
                                    text = "No new MacroFactor rows found in this file.",
                                    style = MaterialTheme.typography.bodyMedium
                                )
                            }
                            if (!outcome.message.isNullOrBlank()) {
                                Text(
                                    text = outcome.message,
                                    style = MaterialTheme.typography.bodySmall
                                )
                            }
                        } else {
                            Text(
                                text = outcome?.error ?: "Unknown import error",
                                style = MaterialTheme.typography.bodyMedium
                            )
                        }
                    }
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    OutlinedButton(
                        onClick = onOpenApp,
                        modifier = Modifier.weight(1f)
                    ) {
                        Text("Open MacroSync")
                    }
                    Button(
                        onClick = onDone,
                        modifier = Modifier.weight(1f),
                        colors = syncPrimaryButtonColors()
                    ) {
                        Text("Done")
                    }
                }
            }
        }
    }
}

@Composable
private fun ImportCountRow(label: String, value: String) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween
    ) {
        Text(text = label, style = MaterialTheme.typography.bodyMedium)
        Text(
            text = value,
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = FontWeight.SemiBold
        )
    }
}
