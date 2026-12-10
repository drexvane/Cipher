# Cipher account sign-in

Cipher Desktop supports email sign-in links and verification codes, Google, and Apple through a Supabase project. Your datasets and chats stay on the computer. Cipher uses the verified account ID to open that account's local workspace.

## Set up Supabase

1. Create or select a Supabase project. Copy its project URL and publishable API key for Cipher.
2. In Auth URL Configuration, allow `http://127.0.0.1:48152/api/auth/callback/*`. The final path segment identifies a single browser handoff. If you choose another local port, use that same port in this URL and in Cipher's configuration. [Redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls)
3. Enable **Email** and email confirmation. Use the default templates to test sign-in links with a project team member's address. Set up custom SMTP to deliver to other addresses. To send codes, include `{{ .Token }}` in both the **Confirm sign up** and **Magic link or OTP** templates. [Email sign-in](https://supabase.com/docs/guides/auth/auth-email-passwordless) · [SMTP setup](https://supabase.com/docs/guides/auth/auth-smtp)
4. Enable **Google** using a Google OAuth web client. Use the Supabase callback shown in the provider settings, typically `https://<project-ref>.supabase.co/auth/v1/callback`, as the authorized redirect URI in Google. [Google setup](https://supabase.com/docs/guides/auth/social-sign-in/auth-google)
5. Enable **Apple** using an Apple Services ID and the Supabase callback shown in the provider settings. Configure the domain, return URL, and client secret in the Apple and Supabase dashboards. Rotate the Apple OAuth secret before its six-month expiry. [Apple setup](https://supabase.com/docs/guides/auth/social-sign-in/auth-apple)
6. Enable **Manual Linking** in Supabase Auth. Cipher uses it when a signed-in user chooses **Connect Google** or **Connect Apple**. If Apple provides a private relay address, sign into your original Cipher account and connect Apple from there to use that workspace. [Identity linking](https://supabase.com/docs/guides/auth/auth-identity-linking)

Keep Google and Apple client secrets in Supabase and keep Apple's signing key in your secret store. Cipher only needs the project URL and publishable key.

## Enable it in Cipher on Windows

Close Cipher, then create `%LOCALAPPDATA%\Cipher\auth.json` with these fields and reopen the app.

```json
{
  "project_url": "https://<project-ref>.supabase.co",
  "publishable_key": "sb_publishable_<your-key>",
  "origin": "http://127.0.0.1:48152"
}
```

The Windows launcher also accepts `CIPHER_SUPABASE_URL`, `CIPHER_SUPABASE_PUBLISHABLE_KEY`, and `CIPHER_AUTH_ORIGIN` as process environment variables. A process variable overrides the corresponding file setting. The configured local port must be available.

Enter your email in Cipher and select **Send sign-in email**. Keep Cipher open while you follow the link or enter the code from the message. Use the same address again to test returning sign-in. Google and Apple launch in your system browser. After consent, return to Cipher. Under **Profile → Connected accounts**, test connecting and disconnecting a second method. Cipher requires one sign-in method to stay connected.

Cipher keeps provider credentials in memory and asks you to sign in again after a full desktop restart. Your account opens the same local workspace after signing in again. For an existing offline workspace, you can take a backup before enabling accounts and restore it into the signed-in workspace. Keep a copy of the backup if you have since added data to the account workspace because restore replaces its contents.
