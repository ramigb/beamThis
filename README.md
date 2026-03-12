# Beam This

Beam This is a small browser-based file transfer app that moves a file from one device to another by showing a looping sequence of QR frames on one screen and scanning them with a camera on another.

It is a static single-page app built with plain HTML, CSS, and JavaScript. There is no build step and no backend.

## Features

- Send files up to 1 MB
- Split file data into QR-friendly chunks
- Broadcast a repeating header -> content -> end QR sequence
- Scan and rebuild the file on a second device
- Control playback speed and manually move between QR frames

## Project Structure

- `index.html`: app shell and UI markup
- `app.js`: sender and receiver logic
- `styles.css`: styling
- `product.md`: product notes

## Local Development

Because the receiver uses `getUserMedia`, the camera only works in a secure context.

- Use `https://` when serving this app on a network or public host
- `http://localhost` may work for local development in supported browsers
- Plain `http://` on a non-localhost address will typically block camera access

If you want to test sender and receiver on different devices, serve the app over HTTPS so the receiving device can access the camera.

## Running The App

This project is static, so any simple web server works.

Example options:

```bash
# Example: local-only testing
python3 -m http.server 8080
```

Then open:

- `http://localhost:8080` for local testing on the same machine
- `https://<your-host>` when testing camera access from another device

## How To Use

### Sender

1. Open the app in a browser.
2. Choose a file up to 1 MB.
3. Prepare the QR sequence.
4. Start the loop, or step through frames manually.

### Receiver

1. Open the same app on another device.
2. Start the camera.
3. Point it at the sender screen.
4. Wait until the file is rebuilt, then download it.

## Notes

- External QR libraries are loaded from CDNs in `index.html`
- Camera support depends on browser and secure-context rules
- Safari is the preferred choice on iPhone/iPad when camera access is limited in other browsers

## Preparing A Repo Push

This folder can be pushed as a plain static site repository.

Typical flow:

```bash
git init
git symbolic-ref HEAD refs/heads/main
git add .
git commit -m "Initial commit"
git remote add origin <your-repo-url>
git push -u origin main
```
