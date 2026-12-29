// Sends a text message or an email through a gateway you connect with two settings:
//   SMS_WEBHOOK_URL   (+ optional SMS_WEBHOOK_TOKEN)    receives  POST {"to":"260971234567","message":"...","from":"Ntchito"}
//   EMAIL_WEBHOOK_URL (+ optional EMAIL_WEBHOOK_TOKEN)  receives  POST {"to":"a@b.com","subject":"...","message":"..."}
// Any service that can accept a web request (a small relay in front of your SMS aggregator or email provider) works.
// With nothing connected, messages are written to the server log and reported as NOT delivered. Never throws.
async function post(url, token, payload) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 8000);
  try {
    const res = await fetch(url, { method: 'POST', signal: ctl.signal, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(payload) });
    return res.ok;
  } catch (e) { console.error('Message gateway problem:', e.message); return false; } finally { clearTimeout(t); }
}

const mask = (to) => { const t = String(to || ''); const at = t.indexOf('@'); return at > 0 ? `${t.slice(0, 1)}***${t.slice(at)}` : `${t.slice(0, 3)}****${t.slice(-2)}`; };

// opts.secret marks a message that holds a one-time code. Those are never written to the log on a live site.
async function send(channel, to, message, subject, opts = {}) {
  const site = process.env.SITE_NAME || 'Ntchito';
  if (channel === 'sms' && process.env.SMS_WEBHOOK_URL) return post(process.env.SMS_WEBHOOK_URL, process.env.SMS_WEBHOOK_TOKEN, { to, message, from: site });
  if (channel === 'email' && process.env.EMAIL_WEBHOOK_URL) return post(process.env.EMAIL_WEBHOOK_URL, process.env.EMAIL_WEBHOOK_TOKEN, { to, subject: subject || site, message });
  // Nothing is connected. While developing, show the message so it can be tested. On a live site keep message text and full
  // addresses out of the logs (logs are copied to other systems); LOG_UNSENT_MESSAGES=true switches it on for ordinary messages only.
  const prod = !['development', 'test'].includes(process.env.NODE_ENV);
  if (!prod || (process.env.LOG_UNSENT_MESSAGES === 'true' && !opts.secret)) console.log(`[not sent: no ${channel} gateway connected] to ${to}: ${message}`);
  else console.log(`[not sent: no ${channel} gateway connected] to ${mask(to)} (${String(message).length} characters, text not logged)`);
  return false;
}

module.exports = { send };
