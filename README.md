# Dashboard Technical README

## Overview
This is a web-based dashboard for the ESP32-S3 Smart LED Controller, designed to run directly from GitHub Pages without a backend. It communicates with the ESP32 via a public MQTT broker.

## Deployment
1. Upload these files to a GitHub repository (e.g., `username.github.io/esp32-dashboard/`).
2. Enable GitHub Pages in the repository settings (source: `main` branch, root folder).

## Local Testing
1. Ensure you have a local server (e.g., `python3 -m http.server 8000`).
2. Open `http://localhost:8000`.
3. Note: The dashboard requires a working MQTT connection. Ensure the broker is accessible.

## MQTT Configuration
- **Broker**: `wss://test.mosquitto.org:8081/mqtt` (Secure WebSocket).
- **Note**: The WSS connection is unverified and relies on the broker's availability.
- **Base Topic**: Preconfigured with the firmware's specific topic string.

## Known Limitations / Unverified Items
- **WSS Endpoint**: The broker URL used (`wss://test.mosquitto.org:8081/mqtt`) has not been live-tested against this specific dashboard client.
- **QoS 0 Commands**: Commands are sent with QoS 0; delivery is not guaranteed. The UI uses pending indicators and `/state` confirmation as a best-effort mechanism.
- **Browser State**: Reconnecting the dashboard will restore state from retained MQTT messages, but will not be aware of changes made while the dashboard was disconnected.
- **Security**: The public MQTT broker `test.mosquitto.org` provides no authentication. Security relies on the uniqueness of the 128-character base topic string (security by obscurity).
