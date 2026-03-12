# Beam This 
A single page app that allows user to transfer files using a device camera.

## How it works

### Sender
- The sender visits the app site
- There is an upload button, the user chooses what file to upload, max 1 mb for now
- The app chunks the data into the size of a big QR code (how big?)
- The app generates all the QR codes that contains the start -> content -> end
- The app plays these images on a reasonable loop that allows the qr to be scanned
- the app keep playing until the stop button is pressed (later this can be automated)

### Reciever
- visits the app site
- chooses to recieve a file
- is asked to allow camera 
- points camera to the screen
- App will scan the QRs 
- App stops when it gets X out of N number 
- App tries to compile the file back
- App shows a download button when file is ready


### Stack
- SPA HTML/JS (no server)
- Pure JS or WebAssembly for the chunking and files operations



