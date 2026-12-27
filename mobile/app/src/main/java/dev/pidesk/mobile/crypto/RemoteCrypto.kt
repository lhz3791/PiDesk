package dev.pidesk.mobile.crypto

import java.math.BigInteger
import java.nio.ByteBuffer
import java.security.AlgorithmParameters
import java.security.KeyFactory
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.PublicKey
import java.security.SecureRandom
import java.security.interfaces.ECPrivateKey
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECPrivateKeySpec
import java.security.spec.PKCS8EncodedKeySpec
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Exact Kotlin mirror of `src-tauri/src/remote/crypto.rs` using built-in
 * Android API 26+ JCA primitives (zero native `.so` crypto dependencies).
 */
object RemoteCrypto {
    private val AAD_V1 = "pidesk-v1".toByteArray(Charsets.UTF_8)
    private val RNG = SecureRandom()

    // Fixed 26-byte X.509 SPKI header for uncompressed NIST P-256 (secp256r1) points.
    private val P256_SPKI_PREFIX = byteArrayOf(
        0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86.toByte(),
        0x48, 0xce.toByte(), 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a,
        0x86.toByte(), 0x48, 0xce.toByte(), 0x3d, 0x03, 0x01, 0x07,
        0x03, 0x42, 0x00,
    )

    private val b64uEncoder = Base64.getUrlEncoder().withoutPadding()
    private val b64uDecoder = Base64.getUrlDecoder()

    fun b64uEncode(bytes: ByteArray): String = b64uEncoder.encodeToString(bytes)

    fun b64uDecode(str: String): ByteArray = b64uDecoder.decode(str)

    fun randomBytes(count: Int): ByteArray = ByteArray(count).also { RNG.nextBytes(it) }

    fun randomB64u(count: Int): String = b64uEncode(randomBytes(count))

    fun constantTimeEquals(a: ByteArray, b: ByteArray): Boolean = MessageDigest.isEqual(a, b)

    fun generateKeyPair(): KeyPair {
        val gen = KeyPairGenerator.getInstance("EC")
        gen.initialize(ECGenParameterSpec("secp256r1"), RNG)
        return gen.generateKeyPair()
    }

    fun encodePrivateKeyPkcs8(key: PrivateKey): String = b64uEncode(key.encoded)

    fun decodePrivateKeyPkcs8(b64u: String): PrivateKey {
        val kf = KeyFactory.getInstance("EC")
        return kf.generatePrivate(PKCS8EncodedKeySpec(b64uDecode(b64u)))
    }

    /** Used by deterministic cross-language test vectors. */
    fun privateKeyFromScalar(scalarBytes: ByteArray): PrivateKey {
        require(scalarBytes.size == 32) { "Expected 32-byte scalar" }
        val params = AlgorithmParameters.getInstance("EC").apply {
            init(ECGenParameterSpec("secp256r1"))
        }.getParameterSpec(ECParameterSpec::class.java)
        val spec = ECPrivateKeySpec(BigInteger(1, scalarBytes), params)
        return KeyFactory.getInstance("EC").generatePrivate(spec)
    }

    fun publicKeyFromPrivate(priv: PrivateKey): PublicKey {
        val ecPriv = priv as ECPrivateKey
        val params = ecPriv.params
        val s = ecPriv.s
        val w = scalarMultiply(params.generator, s, params)
        val pubSpec = java.security.spec.ECPublicKeySpec(w, params)
        return KeyFactory.getInstance("EC").generatePublic(pubSpec)
    }

    private fun bigIntTo32Bytes(n: BigInteger): ByteArray {
        val raw = n.toByteArray()
        return when {
            raw.size == 32 -> raw
            raw.size > 32 -> raw.copyOfRange(raw.size - 32, raw.size)
            else -> ByteArray(32 - raw.size) + raw
        }
    }

    fun encodePublicKey(pub: PublicKey): String {
        val ecPub = pub as ECPublicKey
        val x = bigIntTo32Bytes(ecPub.w.affineX)
        val y = bigIntTo32Bytes(ecPub.w.affineY)
        val sec1 = ByteArray(65)
        sec1[0] = 0x04
        System.arraycopy(x, 0, sec1, 1, 32)
        System.arraycopy(y, 0, sec1, 33, 32)
        return b64uEncode(sec1)
    }

    fun decodePublicKey(b64u: String): PublicKey {
        val sec1 = b64uDecode(b64u)
        require(sec1.size == 65 && sec1[0] == 0x04.toByte()) { "Invalid P-256 public key" }
        val spki = ByteArray(P256_SPKI_PREFIX.size + sec1.size)
        System.arraycopy(P256_SPKI_PREFIX, 0, spki, 0, P256_SPKI_PREFIX.size)
        System.arraycopy(sec1, 0, spki, P256_SPKI_PREFIX.size, sec1.size)
        return KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(spki))
    }

    fun ecdhShared(localPriv: PrivateKey, peerPub: PublicKey): ByteArray {
        val ka = KeyAgreement.getInstance("ECDH")
        ka.init(localPriv)
        ka.doPhase(peerPub, true)
        return ka.generateSecret()
    }

    fun sha256(data: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(data)

    fun hmacSha256(key: ByteArray, data: ByteArray): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key, "HmacSHA256"))
        return mac.doFinal(data)
    }

    fun hkdfSha256_64(ikm: ByteArray, salt: ByteArray, info: ByteArray): ByteArray {
        val prk = hmacSha256(salt, ikm)
        val t1In = ByteArray(info.size + 1)
        System.arraycopy(info, 0, t1In, 0, info.size)
        t1In[info.size] = 1
        val t1 = hmacSha256(prk, t1In)

        val t2In = ByteArray(t1.size + info.size + 1)
        System.arraycopy(t1, 0, t2In, 0, t1.size)
        System.arraycopy(info, 0, t2In, t1.size, info.size)
        t2In[t1.size + info.size] = 2
        val t2 = hmacSha256(prk, t2In)

        return t1 + t2
    }

    data class SessionKeys(
        val c2hKey: ByteArray,
        val h2cKey: ByteArray,
        val transcriptHash: String,
    )

    fun deriveSessionKeys(
        dh1: ByteArray,
        dh2: ByteArray,
        clientNonceRaw: ByteArray,
        hostNonceRaw: ByteArray,
        hostId: String,
        deviceId: String,
        ephClientPub: String,
        clientNonceB64: String,
        ephHostPub: String,
        hostNonceB64: String,
    ): SessionKeys {
        val ikm = dh1 + dh2
        val salt = clientNonceRaw + hostNonceRaw
        val info = "pidesk-remote-v1|$hostId|$deviceId".toByteArray(Charsets.UTF_8)
        val okm = hkdfSha256_64(ikm, salt, info)
        val transcriptMsg =
            "pidesk-v1|$hostId|$deviceId|$ephClientPub|$clientNonceB64|$ephHostPub|$hostNonceB64"
        val transcriptHash = b64uEncode(sha256(transcriptMsg.toByteArray(Charsets.UTF_8)))
        return SessionKeys(
            c2hKey = okm.copyOfRange(0, 32),
            h2cKey = okm.copyOfRange(32, 64),
            transcriptHash = transcriptHash,
        )
    }

    fun confirmTag(key: ByteArray, label: String, transcriptHashB64: String): String {
        val msg = "$label|$transcriptHashB64".toByteArray(Charsets.UTF_8)
        return b64uEncode(hmacSha256(key, msg))
    }

    fun pairReqProof(
        pairCode: ByteArray,
        hostId: String,
        deviceId: String,
        devicePub: String,
        nonce: String,
    ): String {
        val msg = "pair-req|$hostId|$deviceId|$devicePub|$nonce".toByteArray(Charsets.UTF_8)
        return b64uEncode(hmacSha256(pairCode, msg))
    }

    fun pairAckProof(
        pairCode: ByteArray,
        hostId: String,
        deviceId: String,
        nonce: String,
    ): String {
        val msg = "pair-ack|$hostId|$deviceId|$nonce".toByteArray(Charsets.UTF_8)
        return b64uEncode(hmacSha256(pairCode, msg))
    }

    private fun nonceFromSeq(seq: Long): ByteArray {
        val buf = ByteBuffer.allocate(12)
        buf.putInt(0)
        buf.putLong(seq)
        return buf.array()
    }

    class DirectionalCipher(keyBytes: ByteArray) {
        private val keySpec = SecretKeySpec(keyBytes.copyOf(), "AES")
        private var nextSeq: Long = 0

        @Synchronized
        fun encrypt(plaintext: ByteArray): Pair<Long, String> {
            val seq = nextSeq
            nextSeq += 1
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, keySpec, GCMParameterSpec(128, nonceFromSeq(seq)))
            cipher.updateAAD(AAD_V1)
            val ct = cipher.doFinal(plaintext)
            return seq to b64uEncode(ct)
        }

        @Synchronized
        fun decrypt(seq: Long, ctB64: String): ByteArray {
            require(seq == nextSeq) { "Unexpected sequence number: expected $nextSeq, got $seq" }
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, keySpec, GCMParameterSpec(128, nonceFromSeq(seq)))
            cipher.updateAAD(AAD_V1)
            val pt = cipher.doFinal(b64uDecode(ctB64))
            nextSeq += 1
            return pt
        }
    }

    // Minimal affine double-and-add over secp256r1 used only for test-vector public key derivation.
    private fun scalarMultiply(
        point: java.security.spec.ECPoint,
        scalar: BigInteger,
        params: ECParameterSpec,
    ): java.security.spec.ECPoint {
        val p = (params.curve.field as java.security.spec.ECFieldFp).p
        val a = params.curve.a
        var result: java.security.spec.ECPoint = java.security.spec.ECPoint.POINT_INFINITY
        var addend = point
        var k = scalar
        while (k > BigInteger.ZERO) {
            if (k.testBit(0)) result = ecAdd(result, addend, p, a)
            addend = ecAdd(addend, addend, p, a)
            k = k.shiftRight(1)
        }
        return result
    }

    private fun ecAdd(
        p1: java.security.spec.ECPoint,
        p2: java.security.spec.ECPoint,
        p: BigInteger,
        a: BigInteger,
    ): java.security.spec.ECPoint {
        if (p1 == java.security.spec.ECPoint.POINT_INFINITY) return p2
        if (p2 == java.security.spec.ECPoint.POINT_INFINITY) return p1
        if (p1.affineX == p2.affineX && p1.affineY != p2.affineY) {
            return java.security.spec.ECPoint.POINT_INFINITY
        }
        val lambda = if (p1 == p2) {
            val num = p1.affineX.multiply(p1.affineX).multiply(BigInteger.valueOf(3)).add(a)
            val den = p1.affineY.multiply(BigInteger.valueOf(2))
            num.multiply(den.modInverse(p)).mod(p)
        } else {
            val num = p2.affineY.subtract(p1.affineY)
            val den = p2.affineX.subtract(p1.affineX)
            num.multiply(den.modInverse(p)).mod(p)
        }
        val x3 = lambda.multiply(lambda).subtract(p1.affineX).subtract(p2.affineX).mod(p)
        val y3 = lambda.multiply(p1.affineX.subtract(x3)).subtract(p1.affineY).mod(p)
        return java.security.spec.ECPoint(x3, y3)
    }
}
