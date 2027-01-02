# PCC-26 Desktop app: a start that explains itself

- **Project / priority:** PCC, P5 · **Tier:** T3 (writes the sheet's sign-in) · **Owner:** agent · **Cost:** $0
- **Started / updated:** 2027-01-02 / 2027-01-02

## Problem
With an expired Google sign-in the app showed "The agent runtime is not running" and a raw log. "Start again" could not
help, and the only way out was a terminal command and copying a token by hand. The owner found the app hard to use.

## Change
- The runtime starts when the app opens. After "Stop runtime" it waits for the owner.
- One message and one button per problem: expired sign-in, no internet, another bridge, anything else. The log is under "Details".
- "Sign in with Google" in the browser, with PKCE and a random state. Saved only when the account can open the sheet.

## Done when
- [x] Tests, with a simulated Google
- [ ] Independent review
- [ ] Owner signed in with the real account and the agents appear
- [ ] Released

## Known and left
- The sign-in uses the port in `GOOGLE_REDIRECT_URI`, which is also the portal's dev server.
- The first access file still has to be copied by hand.
- The rest of the app's design is unchanged.
