const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** Rolldown passes a byte string to btoa when encoding the module sets in a pull request. */
export function encodeBinary(bytes: string): string {
    // Append one Base64 quartet per three bytes. Bitwise conversion zero-fills the final partial group.
    let encoded = ''
    for (let i = 0; i < bytes.length; i += 3) {
        const bits = (bytes.charCodeAt(i) << 16) | (bytes.charCodeAt(i + 1) << 8) | bytes.charCodeAt(i + 2)
        encoded += alphabet[bits >> 18]
        encoded += alphabet[(bits >> 12) & 63]
        encoded += i + 1 < bytes.length ? alphabet[(bits >> 6) & 63] : '='
        encoded += i + 2 < bytes.length ? alphabet[bits & 63] : '='
    }
    return encoded
}
