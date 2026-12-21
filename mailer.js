// Sends the site's emails (password reset codes) through Brevo's HTTP API.
// Render's free plan blocks the usual mail (SMTP) ports, so an HTTP API is used.
//   BREVO_API_KEY  key from Brevo > SMTP & API > API keys
//   MAIL_FROM      a sender address verified in Brevo > Senders
// For local testing without Brevo, MAIL_LOG_CODES=true prints emails to the
// server log instead. Never set that on the live server.

const isMailReady = () =>
  Boolean(process.env.BREVO_API_KEY && process.env.MAIL_FROM) ||
  process.env.MAIL_LOG_CODES === "true";

const sendMail = async ({ to, subject, text, html }) => {
  if (!process.env.BREVO_API_KEY && process.env.MAIL_LOG_CODES === "true") {
    console.log(`[mail to ${to}] ${subject}\n${text}`);
    return;
  }
  const response = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      accept: "application/json",
      "api-key": process.env.BREVO_API_KEY,
    },
    body: JSON.stringify({
      sender: { name: "Spicy Cravings", email: process.env.MAIL_FROM },
      to: [{ email: to }],
      subject,
      textContent: text,
      htmlContent: html,
    }),
  });
  if (!response.ok) {
    throw new Error(`Brevo answered ${response.status}`);
  }
};

module.exports = { isMailReady, sendMail };
