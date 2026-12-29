// Rules for new passwords, in one place. bcrypt only reads the first 72 bytes, so anything longer would be silently cut:
// refuse it instead, and count bytes (not characters) because a letter such as "é" takes two.
function problem(pw) {
  if (pw.length < 8) return 'Use a password of at least 8 characters.';
  if (Buffer.byteLength(pw, 'utf8') > 72) return 'That password is too long. Use 72 characters or fewer.';
  return null;
}
const MAX_FAILS = 8;          // wrong passwords in a row before the account pauses
const LOCK_MINUTES = 10;
module.exports = { problem, MAX_FAILS, LOCK_MINUTES };
