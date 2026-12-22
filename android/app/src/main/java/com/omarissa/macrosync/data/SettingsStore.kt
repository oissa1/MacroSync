package com.omarissa.macrosync.data

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

class SettingsStore(context: Context) {

    private val prefs: SharedPreferences = createPreferences(context.applicationContext)

    var serverUrl: String
        get() = prefs.getString(KEY_SERVER_URL, null)
            ?.takeIf { it.isNotBlank() }
            ?: DEFAULT_SERVER_URL
        set(value) {
            val normalized = normalizeServerUrl(value)
            if (normalized.isBlank()) {
                prefs.edit().remove(KEY_SERVER_URL).apply()
            } else {
                prefs.edit().putString(KEY_SERVER_URL, normalized).apply()
            }
        }

    var deviceSyncToken: String
        get() = prefs.getString(KEY_DEVICE_TOKEN, "") ?: ""
        set(value) {
            prefs.edit().putString(KEY_DEVICE_TOKEN, value.trim()).apply()
        }

    var userEmail: String?
        get() = prefs.getString(KEY_USER_EMAIL, null)?.takeIf { it.isNotBlank() }
        set(value) {
            val trimmed = value?.trim()?.takeIf { it.isNotBlank() }
            if (trimmed == null) {
                prefs.edit().remove(KEY_USER_EMAIL).apply()
            } else {
                prefs.edit().putString(KEY_USER_EMAIL, trimmed).apply()
            }
        }

    var userName: String?
        get() = prefs.getString(KEY_USER_NAME, null)?.takeIf { it.isNotBlank() }
        set(value) {
            val trimmed = value?.trim()?.takeIf { it.isNotBlank() }
            if (trimmed == null) {
                prefs.edit().remove(KEY_USER_NAME).apply()
            } else {
                prefs.edit().putString(KEY_USER_NAME, trimmed).apply()
            }
        }

    var pendingPkceVerifier: String?
        get() = prefs.getString(KEY_PENDING_PKCE_VERIFIER, null)?.takeIf { it.isNotBlank() }
        set(value) {
            val trimmed = value?.trim()?.takeIf { it.isNotBlank() }
            if (trimmed == null) {
                prefs.edit().remove(KEY_PENDING_PKCE_VERIFIER).apply()
            } else {
                prefs.edit().putString(KEY_PENDING_PKCE_VERIFIER, trimmed).apply()
            }
        }

    var backgroundSyncEnabled: Boolean
        get() = prefs.getBoolean(KEY_BG_SYNC_ENABLED, true)
        set(value) {
            prefs.edit().putBoolean(KEY_BG_SYNC_ENABLED, value).apply()
        }

    var allowFastSync: Boolean
        get() = prefs.getBoolean(KEY_ALLOW_FAST_SYNC, false)
        set(value) {
            prefs.edit().putBoolean(KEY_ALLOW_FAST_SYNC, value).apply()
        }

    var syncIntervalMinutes: Int
        get() {
            if (!allowFastSync) return DEFAULT_SYNC_INTERVAL_MINUTES
            val saved = prefs.getInt(KEY_SYNC_INTERVAL_MINUTES, FAST_SYNC_INTERVAL_MINUTES)
            return if (saved == FAST_SYNC_INTERVAL_MINUTES) {
                FAST_SYNC_INTERVAL_MINUTES
            } else {
                DEFAULT_SYNC_INTERVAL_MINUTES
            }
        }
        set(value) {
            val normalized = if (allowFastSync && value == FAST_SYNC_INTERVAL_MINUTES) {
                FAST_SYNC_INTERVAL_MINUTES
            } else {
                DEFAULT_SYNC_INTERVAL_MINUTES
            }
            prefs.edit().putInt(KEY_SYNC_INTERVAL_MINUTES, normalized).apply()
        }

    var lastSyncAt: String?
        get() = prefs.getString(KEY_LAST_SYNC_AT, null)
        set(value) {
            prefs.edit().putString(KEY_LAST_SYNC_AT, value).apply()
        }

    var lastSyncStatus: String?
        get() = prefs.getString(KEY_LAST_SYNC_STATUS, null)
        set(value) {
            prefs.edit().putString(KEY_LAST_SYNC_STATUS, value).apply()
        }

    var lastSyncError: String?
        get() = prefs.getString(KEY_LAST_SYNC_ERROR, null)
        set(value) {
            prefs.edit().putString(KEY_LAST_SYNC_ERROR, value).apply()
        }

    var hasDismissedQuickStart: Boolean
        get() = prefs.getBoolean(KEY_DISMISSED_QUICK_START, false)
        set(value) {
            prefs.edit().putBoolean(KEY_DISMISSED_QUICK_START, value).apply()
        }

    fun isSignedIn(): Boolean {
        return validateServerUrl(serverUrl) == null && deviceSyncToken.isNotBlank()
    }

    fun isConfigured(): Boolean = isSignedIn()

    fun saveAuth(token: String, email: String?, name: String?) {
        val editor = prefs.edit()
            .putString(KEY_DEVICE_TOKEN, token.trim())
            .remove(KEY_PENDING_PKCE_VERIFIER)
        val cleanEmail = email?.trim()?.takeIf { it.isNotBlank() }
        if (cleanEmail != null) {
            editor.putString(KEY_USER_EMAIL, cleanEmail)
        } else {
            editor.remove(KEY_USER_EMAIL)
        }
        val cleanName = name?.trim()?.takeIf { it.isNotBlank() }
        if (cleanName != null) {
            editor.putString(KEY_USER_NAME, cleanName)
        } else {
            editor.remove(KEY_USER_NAME)
        }
        editor.apply()
    }

    fun clearAuth() {
        prefs.edit()
            .remove(KEY_DEVICE_TOKEN)
            .remove(KEY_USER_EMAIL)
            .remove(KEY_USER_NAME)
            .remove(KEY_PENDING_PKCE_VERIFIER)
            .remove(KEY_ALLOW_FAST_SYNC)
            .remove(KEY_SYNC_INTERVAL_MINUTES)
            .apply()
    }

    fun recordSyncSuccess(syncedAtIso: String, summary: String) {
        prefs.edit()
            .putString(KEY_LAST_SYNC_AT, syncedAtIso)
            .putString(KEY_LAST_SYNC_STATUS, summary)
            .remove(KEY_LAST_SYNC_ERROR)
            .apply()
    }

    fun recordSyncFailure(attemptedAtIso: String, errorMessage: String) {
        prefs.edit()
            .putString(KEY_LAST_SYNC_AT, attemptedAtIso)
            .putString(KEY_LAST_SYNC_STATUS, "Failed")
            .putString(KEY_LAST_SYNC_ERROR, errorMessage)
            .apply()
    }

    companion object {
        const val DEFAULT_SERVER_URL = "https://macros.omarissa.dev"
        const val DEFAULT_SYNC_INTERVAL_MINUTES = 60
        const val FAST_SYNC_INTERVAL_MINUTES = 15

        private const val PREFS_NAME = "macro_sync_secure_prefs"
        private const val KEY_SERVER_URL = "server_url"
        private const val KEY_DEVICE_TOKEN = "device_sync_token"
        private const val KEY_USER_EMAIL = "user_email"
        private const val KEY_USER_NAME = "user_name"
        private const val KEY_PENDING_PKCE_VERIFIER = "pending_pkce_verifier"
        private const val KEY_BG_SYNC_ENABLED = "background_sync_enabled"
        private const val KEY_ALLOW_FAST_SYNC = "allow_fast_sync"
        private const val KEY_SYNC_INTERVAL_MINUTES = "sync_interval_minutes"
        private const val KEY_LAST_SYNC_AT = "last_sync_at"
        private const val KEY_LAST_SYNC_STATUS = "last_sync_status"
        private const val KEY_LAST_SYNC_ERROR = "last_sync_error"
        private const val KEY_DISMISSED_QUICK_START = "dismissed_quick_start"

        fun normalizeServerUrl(raw: String): String {
            return raw.trim().trimEnd('/')
        }

        fun validateServerUrl(raw: String): String? {
            val normalized = normalizeServerUrl(raw)
            if (normalized.isBlank()) {
                return "Server URL is required."
            }
            val parsed = normalized.toHttpUrlOrNull()
                ?: return "Enter a valid URL (e.g. https://macrosync.example.workers.dev)."
            val host = parsed.host
            if (host.isBlank()) {
                return "Server URL must include a valid host."
            }
            val isLocalDevHost = host.equals("localhost", ignoreCase = true) || host == "10.0.2.2"
            if (parsed.scheme != "https" && !(parsed.scheme == "http" && isLocalDevHost)) {
                return "Server URL must use https:// (http:// is only allowed for localhost or 10.0.2.2)."
            }
            return null
        }

        private fun createPreferences(context: Context): SharedPreferences {
            var lastError: Throwable? = null
            repeat(2) {
                try {
                    val masterKey = MasterKey.Builder(context)
                        .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
                        .build()
                    return EncryptedSharedPreferences.create(
                        context,
                        PREFS_NAME,
                        masterKey,
                        EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
                        EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
                    )
                } catch (e: Exception) {
                    lastError = e
                }
            }
            throw IllegalStateException(
                "Unable to initialize encrypted preferences storage for MacroSync credentials.",
                lastError
            )
        }
    }
}
