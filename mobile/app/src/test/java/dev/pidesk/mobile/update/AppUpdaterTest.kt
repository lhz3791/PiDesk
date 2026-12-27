package dev.pidesk.mobile.update

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Base64

class AppUpdaterTest {
    private fun hex(s: String): ByteArray =
        ByteArray(s.length / 2) { i -> s.substring(i * 2, i * 2 + 2).toInt(16).toByte() }

    @Test
    fun verifiesRfc8032EmptyMessageVector() {
        val pub = hex("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a")
        val sig = hex(
            "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155" +
                "5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b",
        )
        assertTrue(Ed25519Verifier.verify(pub, ByteArray(0), sig))
        assertFalse(Ed25519Verifier.verify(pub, byteArrayOf(1), sig))
        val badSig = sig.copyOf().also { it[0] = (it[0].toInt() xor 1).toByte() }
        assertFalse(Ed25519Verifier.verify(pub, ByteArray(0), badSig))
    }

    @Test
    fun verifiesNodeSignedManifestAndRejectsTampering() {
        val pub = "B0kL2oMy2dqUuuXt9SsHJThw07+WXjeM3E2TwXhi82g="
        val msg = """{"version":"0.5.0","notes":"Android online update","assets":{"android-apk":{"url":"https://example.com/pidesk-mobile_0.5.0.apk","sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","size":2048}}}"""
        val sig = "HwJUt9IFPmjj+zjfUfrMitiFWpINTGJfvGeBEOiSPZH2wxKveZN5rpPfiWVcB8jvIOGgrXLGQEVBSlPlja84BA=="

        val ok = AppUpdater.verifyAndParseManifest(msg.toByteArray(), sig, pub, "0.4.13")
        assertTrue(ok is UpdateCheckResult.Available)
        val avail = (ok as UpdateCheckResult.Available).update
        assertEquals("0.5.0", avail.version)
        assertEquals("https://example.com/pidesk-mobile_0.5.0.apk", avail.asset.url)

        val same = AppUpdater.verifyAndParseManifest(msg.toByteArray(), sig, pub, "0.5.0")
        assertTrue(same is UpdateCheckResult.UpToDate)

        val tampered = AppUpdater.verifyAndParseManifest(msg.replace("0.5.0", "0.9.9").toByteArray(), sig, pub, "0.4.13")
        assertTrue(tampered is UpdateCheckResult.Error)
    }

    @Test
    fun comparesSemverAndBuildsSignatureUrl() {
        assertTrue(AppUpdater.compareSemver("0.4.14", "0.4.13") > 0)
        assertTrue(AppUpdater.compareSemver("0.5.0", "0.4.99") > 0)
        assertEquals(0, AppUpdater.compareSemver("v0.4.13", "0.4.13"))
        assertTrue(AppUpdater.compareSemver("0.4.13-beta.1", "0.4.13") < 0)
        assertEquals(
            "https://example.com/latest.json.sig?t=123",
            AppUpdater.manifestSignatureUrl("https://example.com/latest.json?t=123"),
        )
        assertEquals(
            "https://example.com/latest.json.sig",
            AppUpdater.manifestSignatureUrl("https://example.com/latest.json"),
        )
        // Sanity check Base64 decoding matches Node output length.
        assertEquals(32, Base64.getDecoder().decode("B0kL2oMy2dqUuuXt9SsHJThw07+WXjeM3E2TwXhi82g=").size)
    }
}
