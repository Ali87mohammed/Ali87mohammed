// Settings read from the environment, in one place.
// "Live" is the safe default: anything except an explicit development or test run gets the strict settings, so a forgotten
// NODE_ENV can no longer switch the safety checks off.
const isDev = ['development', 'test'].includes(process.env.NODE_ENV);
const isProd = !isDev;
const hasSms = !!process.env.SMS_WEBHOOK_URL;
const hasEmail = !!process.env.EMAIL_WEBHOOK_URL;

module.exports = {
  isProd, hasSms, hasEmail,
  // People must verify a phone or email before applying or posting. Defaults to ON only when a text or email
  // gateway is connected, because otherwise nobody could receive a code.
  requireVerification: process.env.REQUIRE_VERIFICATION ? process.env.REQUIRE_VERIFICATION === 'true' : (hasSms || hasEmail),
  // Shows the code on screen. For testing only. Never switch this on for the live site.
  showCodes: process.env.SHOW_CODES === 'true' && !isProd,
  showCodesRequestedInProd: process.env.SHOW_CODES === 'true' && isProd
};
