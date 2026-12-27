package dev.pidesk.mobile.crypto

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class RemoteCryptoTest {
    @Test
    fun deterministicCrossLanguageVectorMatchesRust() {
        val hostId = "00000000-0000-4000-8000-000000000001"
        val deviceId = "00000000-0000-4000-8000-000000000002"
        val hostStatic = RemoteCrypto.privateKeyFromScalar(ByteArray(32) { 0x11 })
        val devStatic = RemoteCrypto.privateKeyFromScalar(ByteArray(32) { 0x22 })
        val ephHost = RemoteCrypto.privateKeyFromScalar(ByteArray(32) { 0x33 })
        val ephClient = RemoteCrypto.privateKeyFromScalar(ByteArray(32) { 0x44 })
        val clientNonce = ByteArray(16) { 0x55 }
        val hostNonce = ByteArray(16) { 0x66 }
        val pairCode = ByteArray(32) { 0x77 }

        val hostPub = RemoteCrypto.encodePublicKey(RemoteCrypto.publicKeyFromPrivate(hostStatic))
        val devPub = RemoteCrypto.encodePublicKey(RemoteCrypto.publicKeyFromPrivate(devStatic))
        val ephHostPub = RemoteCrypto.encodePublicKey(RemoteCrypto.publicKeyFromPrivate(ephHost))
        val ephClientPub = RemoteCrypto.encodePublicKey(RemoteCrypto.publicKeyFromPrivate(ephClient))
        val clientNonceB64 = RemoteCrypto.b64uEncode(clientNonce)
        val hostNonceB64 = RemoteCrypto.b64uEncode(hostNonce)

        assertEquals("BAIX5hfwtkQ5KCePlpmeaaI6TywVK99tbN9m5bgCgtTtGUp968uXcS0t2jyoWqh2Wlb0X8dYWZZS8ol8ZTBuV5Q", hostPub)
        assertEquals("BNZak5d8qj0bCBhS_1ennkZfFmBXcwS66tUF3TpIWJzzUBheiVNy32Ih6joTdVfkc_3bZ1XwW9UHw8Uz_OnJEoU", devPub)
        assertEquals("BFGnWAgziY6hsYPL1zUKQJkHjG7xweGOlwzXaDA18l59ARBSJxKwtafP8IFoVIaYSpTmgx7axG5zYPqdg0p6gaE", ephHostPub)
        assertEquals("BFs2iQ2svXyalrt0oe4os9LXW3LgmiDvJc-Ob9ip8DUNDhS-2NRoKjTYNTi9_1uW6JpmZuwNtXRdAvoSEAct91o", ephClientPub)

        val dh1 = RemoteCrypto.ecdhShared(ephClient, RemoteCrypto.decodePublicKey(ephHostPub))
        val dh2 = RemoteCrypto.ecdhShared(devStatic, RemoteCrypto.decodePublicKey(hostPub))
        assertEquals("Ujj5-VaBLnWRiJU5D6BXogY6pm1NXu--bs3PeDQtKSI", RemoteCrypto.b64uEncode(dh1))
        assertEquals("zPwmH1gZPJjKStSlO7rG8O4pvE1IQ4CQRGkIYiynmvY", RemoteCrypto.b64uEncode(dh2))

        val keys = RemoteCrypto.deriveSessionKeys(
            dh1, dh2, clientNonce, hostNonce,
            hostId, deviceId,
            ephClientPub, clientNonceB64, ephHostPub, hostNonceB64,
        )
        assertEquals("1jKnpEzRgo1zdF11e90YsXOOPGPQlCf9iXDhaFFnMfw", keys.transcriptHash)
        assertEquals("cakxSBQXwFcGVE1qwtaEe-82mVpx_3kIvk7QT2NmCr8", RemoteCrypto.b64uEncode(keys.c2hKey))
        assertEquals("9MC6MK5zO72tSX77ny7GJ26dbW88Y6z37_uGgCwhmsw", RemoteCrypto.b64uEncode(keys.h2cKey))
        assertEquals("Q3unnIoF4QuVSH9wosVO5B_ivX_SdRaedWDXQ6U_JLw", RemoteCrypto.confirmTag(keys.h2cKey, "host-ok", keys.transcriptHash))
        assertEquals("p28Dtczrmv9FEVMSzozGx2p0ah3Nb0Rdfa17E2GLIRw", RemoteCrypto.confirmTag(keys.c2hKey, "client-ok", keys.transcriptHash))
        assertEquals("RadcUzhIpg7vD_jDNFZbbOhp9feZ7DGdYT79t6IrZNk", RemoteCrypto.pairReqProof(pairCode, hostId, deviceId, devPub, clientNonceB64))
        assertEquals("QKGoxKgHrBH8IocGknhCQpiFSu3dj7L7kVjBdFbATK4", RemoteCrypto.pairAckProof(pairCode, hostId, deviceId, clientNonceB64))

        val plaintext = """{"kind":"ping","ts":42}""".toByteArray(Charsets.UTF_8)
        val enc = RemoteCrypto.DirectionalCipher(keys.c2hKey)
        val (seq, ct) = enc.encrypt(plaintext)
        assertEquals(0L, seq)
        assertEquals("RZQjs6S4GM9gr-bBF2lOxfAk59_IVu_mZyoZGB20Ll4ArSQmI08G", ct)

        val dec = RemoteCrypto.DirectionalCipher(keys.c2hKey)
        assertEquals(String(plaintext), String(dec.decrypt(seq, ct)))
        assertThrows(IllegalArgumentException::class.java) {
            dec.decrypt(0L, ct)
        }
    }
}
