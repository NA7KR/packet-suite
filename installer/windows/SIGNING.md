# Code signing the Windows builds

Both Windows builds (Packet Suite and DigiStation) can be signed with a Certum cloud (SimplySign) certificate.
Signing is off unless `WIN_SIGN_SHA1` is set, so anyone can build without a certificate.

## Once, on the PC that builds

1. Install Certum's SimplySign Desktop and sign in with the code from the SimplySign phone app. While you are signed in,
   the certificate is in the Windows certificate store.
2. Find its thumbprint (it is not secret):

   ```powershell
   Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert | Format-List Subject, NotAfter, Thumbprint
   ```

`signtool.exe` comes with DigiStation's build dependencies (`npm install` in `apps/digistation`), for both builds.

## Each signed build

1. Sign in to SimplySign Desktop.
2. In the PowerShell window you build in, set the thumbprint:

   ```powershell
   $env:WIN_SIGN_SHA1 = '<thumbprint>'
   ```

3. Build as usual: `node installer/windows/build-win.js` (Packet Suite), or `npm run dist:win` in `apps/digistation`.
4. Check the results, which should say `Valid`:

   ```powershell
   Get-AuthenticodeSignature release\*.exe | Format-List Path, Status, SignerCertificate, TimeStamperCertificate
   ```

5. Only then make `SHA256SUMS`: signing changes the files.

If signing fails (not signed in, wrong thumbprint, no internet for the time stamp) the build stops with an error. Without
`WIN_SIGN_SHA1` the Packet Suite build ends with `not signed`, and DigiStation's builds without a word.

## What is signed

- Packet Suite: the setup program and the uninstaller. The bundled `node.exe` keeps its own publisher's signature.
- DigiStation: the app, the setup program, its uninstaller and the portable program.

## Settings

| Variable | Meaning |
|---|---|
| `WIN_SIGN_SHA1` | Thumbprint of the certificate; empty = don't sign |
| `WIN_SIGN_TIMESTAMP` | RFC 3161 time stamp server (default `http://time.certum.pl`) |
| `SIGNTOOL` | Path of another `signtool.exe` |

The time stamp keeps a signed file valid after the certificate expires.
