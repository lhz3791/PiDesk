package dev.pidesk.mobile.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import dev.pidesk.mobile.protocol.BoundHost
import dev.pidesk.mobile.protocol.remoteJson
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.encodeToString
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Multi-device persistence wrapped with an AES-256-GCM key living inside
 * the Android Keystore so private keys and relay secrets never sit in plaintext.
 */
class DeviceStore(context: Context) {
    private val file = File(context.filesDir, "bound-hosts.enc")
    private val _hosts = MutableStateFlow(load())
    val hosts: StateFlow<List<BoundHost>> = _hosts.asStateFlow()

    private fun masterKey(): SecretKey {
        val ks = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
        val existing = ks.getKey(KEY_ALIAS, null) as? SecretKey
        if (existing != null) return existing
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
        gen.init(
            KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return gen.generateKey()
    }

    private fun load(): List<BoundHost> {
        if (!file.exists()) return emptyList()
        return runCatching {
            val raw = file.readBytes()
            if (raw.size < 13) return emptyList()
            val iv = raw.copyOfRange(0, 12)
            val ct = raw.copyOfRange(12, raw.size)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, masterKey(), GCMParameterSpec(128, iv))
            val json = String(cipher.doFinal(ct), Charsets.UTF_8)
            remoteJson.decodeFromString<List<BoundHost>>(json)
        }.getOrDefault(emptyList())
    }

    @Synchronized
    private fun save(next: List<BoundHost>) {
        val plain = remoteJson.encodeToString(next).toByteArray(Charsets.UTF_8)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, masterKey())
        val ct = cipher.doFinal(plain)
        val blob = cipher.iv + ct
        val tmp = File(file.parentFile, "${file.name}.tmp")
        tmp.writeBytes(blob)
        if (!tmp.renameTo(file)) {
            file.writeBytes(blob)
            tmp.delete()
        }
        _hosts.value = next.sortedWith(compareByDescending<BoundHost> { it.pinned }.thenBy { it.alias.lowercase() })
    }

    fun upsert(host: BoundHost) {
        val next = _hosts.value.filterNot { it.hostId == host.hostId } + host
        save(next)
    }

    fun update(hostId: String, transform: (BoundHost) -> BoundHost) {
        val next = _hosts.value.map { if (it.hostId == hostId) transform(it) else it }
        save(next)
    }

    fun remove(hostId: String) {
        save(_hosts.value.filterNot { it.hostId == hostId })
    }

    fun get(hostId: String): BoundHost? = _hosts.value.find { it.hostId == hostId }

    private companion object {
        const val KEYSTORE_PROVIDER = "AndroidKeyStore"
        const val KEY_ALIAS = "pidesk_device_store_v1"
    }
}
