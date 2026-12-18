# Google sign-in

Create a Google OAuth client for a **web application** in [Google Auth Platform](https://console.cloud.google.com/auth/clients). Configure the consent screen and register the exact redirect URI for each environment:

- Local development: `http://localhost:3000/api/auth/google/callback`
- Railway: `https://frontend-production-08b17087.up.railway.app/api/auth/google/callback`

Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in the backend environment only. Apply `google_auth_5.sql` using the normal migration runner. The login button is enabled only when both variables are configured. Follow [Google's OpenID Connect documentation](https://developers.google.com/identity/openid-connect/openid-connect) for consent-screen setup and production verification. Use a separate local OAuth client if desired.

The backend stores a single-use, browser-bound authorization attempt for ten minutes and applies PKCE and nonce verification. It validates Google's signed ID token against the configured client ID and then issues the application's existing session cookies. Existing verified Gmail or Google Workspace email accounts may link to their Google subject when Google is authoritative for that email. Unverified accounts require the original email verification flow. Google sign-in is limited to Gmail and Google Workspace addresses because Google does not continuously verify ownership of third-party addresses. Users with third-party addresses can register and sign in through email. Google-created users may set a password through the existing email reset flow. They can edit their profile after signing in.
