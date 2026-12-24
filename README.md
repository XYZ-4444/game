# DualPlay Turbo Arena 2.3

Play car football on a Mac using your phone as a controller.

## Set up phone play

1. Connect the Mac and phone to the same Wi-Fi.
2. Extract the ZIP and open its folder in VS Code. Open the integrated terminal.
3. With Node.js 18 or later installed, run `node server.js`. Leave the terminal running.
4. On the Mac, open http://127.0.0.1:8000.
5. In **Play from your phone**, select **Blue / Player 1**. Scan the QR code using the phone's Camera app and open the link.
6. Once the phone displays **Arena connected**, tap **Kick off / rematch**. Hold your phone sideways for layout A. Push the left thumbstick in the direction you want the car to go. Push it farther to drive faster and release it to coast. With your right thumb, hold **Boost** or tap **Dash**.

For a two-player match, select **1 vs 1 • Local controllers** on the Mac and scan the **Orange / Player 2** QR code with a second phone. The keyboard can also control either team.

The pairing server and QR generator are included. Node.js can run them without installing packages. The Mac serves the controller page over Wi-Fi. Pairing links are valid until the server is restarted.

## If the phone cannot connect

- On the Mac, use the local address printed by the server. The pairing card appears only on the Mac's loopback address.
- If macOS prompts you to allow incoming connections for Node.js, allow it on the network used for the demo.
- When multiple Mac network addresses are listed, select the one for the shared Wi-Fi.
- If guest Wi-Fi blocks devices from reaching each other, use another shared network.
- If port 8000 is in use, run `PORT=8001 node server.js` and open http://127.0.0.1:8001.
- After restarting the server, reload the arena and scan the fresh QR code.

The browser-tab controllers still work when the three frontend files are served through VS Code Live Server. For phone play, use the bundled server.

Press **Ctrl+C** in the terminal to stop the pairing server.
