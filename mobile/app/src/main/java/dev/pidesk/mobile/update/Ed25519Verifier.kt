package dev.pidesk.mobile.update

import java.math.BigInteger
import java.security.MessageDigest

/**
 * Pure-Kotlin RFC 8032 Ed25519 signature verifier.
 * Runs identically on Android API 26–35+ with zero native `.so` dependencies.
 */
object Ed25519Verifier {
    private val P = BigInteger.ONE.shiftLeft(255).subtract(BigInteger.valueOf(19))
    private val L = BigInteger.ONE.shiftLeft(252)
        .add(BigInteger("27742317777372353535851937790883648493"))
    private val D = BigInteger("-121665")
        .multiply(BigInteger("121666").modInverse(P))
        .mod(P)
    private val SQRT_M1 = BigInteger.valueOf(2)
        .modPow(P.subtract(BigInteger.ONE).divide(BigInteger.valueOf(4)), P)
    private val EIGHT = BigInteger.valueOf(8)
    private val P_PLUS_3_DIV_8 = P.add(BigInteger.valueOf(3)).divide(BigInteger.valueOf(8))

    private data class Point(val x: BigInteger, val y: BigInteger, val z: BigInteger, val t: BigInteger)

    private val NEUTRAL = Point(BigInteger.ZERO, BigInteger.ONE, BigInteger.ONE, BigInteger.ZERO)

    private val BASE_POINT: Point by lazy {
        val by = BigInteger.valueOf(4).multiply(BigInteger.valueOf(5).modInverse(P)).mod(P)
        val bx = recoverX(by, false) ?: error("Invalid Ed25519 base point")
        Point(bx, by, BigInteger.ONE, bx.multiply(by).mod(P))
    }

    fun verify(publicKey: ByteArray, message: ByteArray, signature: ByteArray): Boolean {
        if (publicKey.size != 32 || signature.size != 64) return false
        val aPoint = decodePoint(publicKey) ?: return false
        val rBytes = signature.copyOfRange(0, 32)
        val sBytes = signature.copyOfRange(32, 64)
        val rPoint = decodePoint(rBytes) ?: return false
        val s = fromLittleEndian(sBytes)
        if (s >= L) return false

        val sha512 = MessageDigest.getInstance("SHA-512")
        sha512.update(rBytes)
        sha512.update(publicKey)
        sha512.update(message)
        val k = fromLittleEndian(sha512.digest()).mod(L)

        // Cofactor-safe RFC 8032 check: [8][S]B == [8]R + [8][k]A
        val lhs = mul8(scalarMul(BASE_POINT, s))
        val rhs = mul8(pointAdd(rPoint, scalarMul(aPoint, k)))
        return samePoint(lhs, rhs)
    }

    private fun fromLittleEndian(bytes: ByteArray): BigInteger {
        val be = ByteArray(bytes.size)
        for (i in bytes.indices) be[i] = bytes[bytes.size - 1 - i]
        return BigInteger(1, be)
    }

    private fun recoverX(y: BigInteger, signBit: Boolean): BigInteger? {
        if (y >= P) return null
        val y2 = y.multiply(y).mod(P)
        val num = y2.subtract(BigInteger.ONE).mod(P)
        val den = D.multiply(y2).add(BigInteger.ONE).mod(P)
        if (den == BigInteger.ZERO) return null
        val x2 = num.multiply(den.modInverse(P)).mod(P)
        if (x2 == BigInteger.ZERO) return if (signBit) null else BigInteger.ZERO
        var x = x2.modPow(P_PLUS_3_DIV_8, P)
        if (x.multiply(x).mod(P) != x2) {
            x = x.multiply(SQRT_M1).mod(P)
        }
        if (x.multiply(x).mod(P) != x2) return null
        if (x.testBit(0) != signBit) x = P.subtract(x)
        return x
    }

    private fun decodePoint(enc: ByteArray): Point? {
        if (enc.size != 32) return null
        val signBit = (enc[31].toInt() and 0x80) != 0
        val yCopy = enc.copyOf()
        yCopy[31] = (yCopy[31].toInt() and 0x7F).toByte()
        val y = fromLittleEndian(yCopy)
        val x = recoverX(y, signBit) ?: return null
        return Point(x, y, BigInteger.ONE, x.multiply(y).mod(P))
    }

    private fun pointAdd(p: Point, q: Point): Point {
        val a = p.y.subtract(p.x).multiply(q.y.subtract(q.x)).mod(P)
        val b = p.y.add(p.x).multiply(q.y.add(q.x)).mod(P)
        val c = BigInteger.valueOf(2).multiply(p.t).multiply(q.t).multiply(D).mod(P)
        val d = BigInteger.valueOf(2).multiply(p.z).multiply(q.z).mod(P)
        val e = b.subtract(a).mod(P)
        val f = d.subtract(c).mod(P)
        val g = d.add(c).mod(P)
        val h = b.add(a).mod(P)
        return Point(
            x = e.multiply(f).mod(P),
            y = g.multiply(h).mod(P),
            z = f.multiply(g).mod(P),
            t = e.multiply(h).mod(P),
        )
    }

    private fun scalarMul(point: Point, scalar: BigInteger): Point {
        var result = NEUTRAL
        var addend = point
        var k = scalar
        while (k > BigInteger.ZERO) {
            if (k.testBit(0)) result = pointAdd(result, addend)
            addend = pointAdd(addend, addend)
            k = k.shiftRight(1)
        }
        return result
    }

    private fun mul8(p: Point): Point = scalarMul(p, EIGHT)

    private fun samePoint(p: Point, q: Point): Boolean {
        val xEq = p.x.multiply(q.z).mod(P) == q.x.multiply(p.z).mod(P)
        val yEq = p.y.multiply(q.z).mod(P) == q.y.multiply(p.z).mod(P)
        return xEq && yEq
    }
}
