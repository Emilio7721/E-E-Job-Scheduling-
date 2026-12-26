# Website, iPhone and Android

There are three ways in, all the same app and the same data:

| | How people get it | What you need |
|---|---|---|
| **Website** | Open the address in any browser | Nothing more |
| **Home screen** | Install it from the browser (the app shows how) | Nothing more |
| **Store apps** | App Store / Google Play | The accounts below |

The home-screen install already gives phones an icon, full screen and
notifications. The store apps add a store listing and Apple's and Google's own
notification services.

The store apps are a native shell around the live site, so a website deploy
updates every phone at once. The shell itself changes rarely.

## Before you start

- An [Apple Developer](https://developer.apple.com/programs/) membership (yearly fee) and a **Mac with Xcode**.
- A [Google Play Console](https://play.google.com/console/) account (one-time fee) and **Android Studio**.
- **Node 24 or newer** on that computer (the server itself is fine on 22).
- The site live on HTTPS.

Put your address in `mobile/app.config.json` as `appUrl`. The app ID there,
`com.eemanagement.crew`, is permanent once published. To use another, change it before
the first upload in that file, in Android's `app/build.gradle` and in Xcode.

```bash
cd mobile && npm install
```

## Android

```bash
npm run android
```

Android Studio opens the project: run it on a phone, or **Build → Generate Signed App
Bundle** for the store. Keep the signing key safe and out of the repository.

**Notifications:** create a project at [Firebase](https://console.firebase.google.com/), add an
Android app with the app ID, and put its `google-services.json` in
`mobile/android/app/`. Then *Project settings → Service accounts → Generate new
private key*, and paste that whole JSON into the server variable
**`FCM_SERVICE_ACCOUNT`**. Do both together: with the server variable set, an app
built without the file crashes when someone turns notifications on.

## iPhone and iPad

```bash
npm run ios
```

In Xcode choose your team under *Signing & Capabilities*, run it on a phone, then
**Product → Archive** to send it to TestFlight.

**Notifications:** in the Apple developer site, *Keys → +* with *Apple Push
Notifications service*. **Not yet proven on Cloudflare:** test it on
a real iPhone before relying on it. Set on the server: **`APNS_KEY`** (contents of the `.p8` file),
**`APNS_KEY_ID`**, **`APNS_TEAM_ID`** and **`APNS_BUNDLE_ID`** (the app ID). An app run straight
from Xcode also needs `APNS_HOST=https://api.sandbox.push.apple.com`; remove it for
TestFlight and the App Store.

## Getting through review

Apple can refuse apps it sees as a repackaged website (guideline 4.2), and this
one is for a single company's staff. The realistic routes:

- **[Unlisted distribution](https://developer.apple.com/support/unlisted-app-distribution/)**: reviewed, but reached only by a link you share. The best fit.
- **TestFlight**: quick to start; each build lasts 90 days.
- **Google Play closed or internal testing** for a private Android group.

Expect both stores to also ask for a privacy policy, a demo sign-in for the
reviewer, and a way for people to delete their account. Today only an admin can remove
someone, so plan for that before submitting.

If a store says no, the home-screen install still covers both phones.
