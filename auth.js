// Password hashing and session tokens, using the built-in Web Crypto. Passwords are never stored, only a salted hash.
const enc = new TextEncoder();
const b64 = u => btoa(String.fromCharCode(...u)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64 = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
const ITER = 100000;
const pbk = async (pw, salt, it) => new Uint8Array(await crypto.subtle.deriveBits({name: "PBKDF2", hash: "SHA-256", salt, iterations: it}, await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveBits"]), 256));
export const rand = n => b64(crypto.getRandomValues(new Uint8Array(n)));
export const sha256 = async s => b64(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s))));
export const same = (a, b) => { a = String(a); b = String(b); if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
export async function hashPw(pw) { const salt = crypto.getRandomValues(new Uint8Array(16)); return {pw_hash: b64(await pbk(pw, salt, ITER)), pw_salt: b64(salt), iterations: ITER}; }
export async function verifyPw(pw, o) { return same(b64(await pbk(pw, unb64(o.pw_salt), o.iterations)), o.pw_hash); }
