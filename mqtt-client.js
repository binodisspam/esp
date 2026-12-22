/**
 * MQTT Client Wrapper for ESP32 LED Controller
 * Handles WSS connection, subscriptions, publishing, and reconnection logic.
 *
 * NOTE: wss://test.mosquitto.org:8081/mqtt is UNVERIFIED.
 * The mosquitto.org broker documents WebSocket support on port 8080 (WS) and 8081 (WSS),
 * but the exact path (/mqtt) and WSS availability should be tested.
 * If connection fails, try: wss://test.mosquitto.org:8081/ or ws://test.mosquitto.org:8080/mqtt
 */

const DEFAULT_BASE_TOPIC = '7f4c91e8a62d0b35c8f17e4a9d63b205e1a74f90c36d82b5a9e0417c6f28d35b4a8e1c70d95f326b';
const DEFAULT_BROKER_URL = 'wss://test.mosquitto.org:8081/mqtt';

const TOPICS = {
  COMMAND: '/command',
  STATE: '/state',
  SENSORS: '/sensors',
  STATUS: '/status',
};

class MqttClient {
  constructor() {
    this.client = null;
    this.baseTopic = DEFAULT_BASE_TOPIC;
    this.brokerUrl = DEFAULT_BROKER_URL;
    this.isConnected = false;
    this.handlers = {
      message: new Map(),
      connectionChange: [],
      deviceStatusChange: [],
      error: [],
    };
    this.pendingCommands = new Map(); // commandId -> { command, timestamp, resolve, reject }
    this.commandId = 0;
    this.reconnectTimer = null;
    this.reconnectDelay = 1000;
    this.maxReconnectDelay = 30000;
    this.reconnectAttempts = 0;
  }

  /**
   * Configure the client (call before connect)
   */
  configure({ baseTopic, brokerUrl } = {}) {
    if (baseTopic) this.baseTopic = baseTopic.trim();
    if (brokerUrl) this.brokerUrl = brokerUrl.trim();
  }

  /**
   * Get full topic with base prefix
   */
  getTopic(suffix) {
    return `${this.baseTopic}${suffix}`;
  }

  /**
   * Connect to MQTT broker over WSS
   */
  connect() {
    if (this.client?.connected) {
      return Promise.resolve();
    }

    return new Promise((resolve, reject) => {
      try {
        this.client = mqtt.connect(this.brokerUrl, {
          clientId: `esp32-dashboard-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          clean: true,
          reconnectPeriod: 0, // We handle reconnection manually
          connectTimeout: 10000,
          keepalive: 30,
          protocolVersion: 4, // MQTT 3.1.1
        });

        this.client.on('connect', () => {
          this.isConnected = true;
          this.reconnectAttempts = 0;
          this.reconnectDelay = 1000;
          this._notifyConnectionChange(true);
          this._subscribeAll();
          resolve();
        });

        this.client.on('close', () => {
          this.isConnected = false;
          this._notifyConnectionChange(false);
          this._scheduleReconnect();
        });

        this.client.on('error', (err) => {
          this._notifyError(err);
          if (!this.isConnected) {
            reject(err);
          }
        });

        this.client.on('message', (topic, payload) => {
          this._handleMessage(topic, payload);
        });

        this.client.on('offline', () => {
          this.isConnected = false;
          this._notifyConnectionChange(false);
        });

      } catch (err) {
        reject(err);
      }
    });
  }

  /**
   * Disconnect from broker
   */
  disconnect() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.client) {
      this.client.end(true);
      this.client = null;
    }
    this.isConnected = false;
  }

  /**
   * Publish a command to the ESP32
   * Returns a promise that resolves when the command is sent (not when acknowledged)
   */
  publishCommand(command) {
    if (!this.client?.connected) {
      return Promise.reject(new Error('MQTT not connected'));
    }

    const topic = this.getTopic(TOPICS.COMMAND);
    const payload = JSON.stringify(command);

    return new Promise((resolve, reject) => {
      this.client.publish(topic, payload, { qos: 0, retain: false }, (err) => {
        if (err) {
          reject(err);
        } else {
          // Track pending command for confirmation
          const commandId = ++this.commandId;
          this.pendingCommands.set(commandId, {
            command,
            timestamp: Date.now(),
            resolve,
            reject,
          });
          // Auto-cleanup after 10s
          setTimeout(() => {
            if (this.pendingCommands.has(commandId)) {
              this.pendingCommands.delete(commandId);
            }
          }, 10000);
        }
      });
    });
  }

  /**
   * Subscribe to a topic suffix
   */
  subscribe(suffix, handler) {
    const topic = this.getTopic(suffix);
    if (!this.handlers.message.has(topic)) {
      this.handlers.message.set(topic, []);
    }
    this.handlers.message.get(topic).push(handler);

    if (this.client?.connected) {
      this.client.subscribe(topic, { qos: 0 }, (err) => {
        if (err) this._notifyError(err);
      });
    }
  }

  /**
   * Unsubscribe from a topic suffix
   */
  unsubscribe(suffix, handler) {
    const topic = this.getTopic(suffix);
    const handlers = this.handlers.message.get(topic);
    if (handlers) {
      const idx = handlers.indexOf(handler);
      if (idx >= 0) handlers.splice(idx, 1);
      if (handlers.length === 0 && this.client?.connected) {
        this.client.unsubscribe(topic);
        this.handlers.message.delete(topic);
      }
    }
  }

  /**
   * Register connection change handler
   */
  onConnectionChange(handler) {
    this.handlers.connectionChange.push(handler);
    return () => {
      const idx = this.handlers.connectionChange.indexOf(handler);
      if (idx >= 0) this.handlers.connectionChange.splice(idx, 1);
    };
  }

  /**
   * Register device status change handler
   */
  onDeviceStatusChange(handler) {
    this.handlers.deviceStatusChange.push(handler);
    return () => {
      const idx = this.handlers.deviceStatusChange.indexOf(handler);
      if (idx >= 0) this.handlers.deviceStatusChange.splice(idx, 1);
    };
  }

  /**
   * Register error handler
   */
  onError(handler) {
    this.handlers.error.push(handler);
    return () => {
      const idx = this.handlers.error.indexOf(handler);
      if (idx >= 0) this.handlers.error.splice(idx, 1);
    };
  }

  /**
   * Check if connected to broker
   */
  getConnectionState() {
    return this.isConnected;
  }

  // Private methods

  _subscribeAll() {
    const topics = [
      this.getTopic(TOPICS.STATE),
      this.getTopic(TOPICS.SENSORS),
      this.getTopic(TOPICS.STATUS),
    ];

    topics.forEach(topic => {
      this.client.subscribe(topic, { qos: 0 }, (err) => {
        if (err) this._notifyError(err);
      });
    });
  }

  _handleMessage(topic, payload) {
    const message = {
      topic,
      payload: payload.toString(),
      timestamp: Date.now(),
    };

    // Handle device status (LWT) separately
    if (topic === this.getTopic(TOPICS.STATUS)) {
      const status = message.payload.trim();
      this._notifyDeviceStatusChange(status === 'online');
    }

    // Notify topic-specific handlers
    const handlers = this.handlers.message.get(topic);
    if (handlers) {
      handlers.forEach(h => h(message));
    }

    // Check for command confirmations via /state
    if (topic === this.getTopic(TOPICS.STATE)) {
      this._checkPendingCommands(message);
    }
  }

  _checkPendingCommands(stateMessage) {
    try {
      const state = JSON.parse(stateMessage.payload);
      // Find pending commands that match this state
      for (const [id, pending] of this.pendingCommands.entries()) {
        const cmd = pending.command;
        let matches = true;
        for (const key of Object.keys(cmd)) {
          if (state[key] !== cmd[key]) {
            matches = false;
            break;
          }
        }
        if (matches) {
          pending.resolve(state);
          this.pendingCommands.delete(id);
          break; // Only confirm one command per state update
        }
      }
    } catch {
      // Ignore parse errors
    }
  }

  _scheduleReconnect() {
    if (this.reconnectTimer) return;

    const delay = Math.min(this.reconnectDelay * Math.pow(1.5, this.reconnectAttempts), this.maxReconnectDelay);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.reconnectAttempts++;
      this.connect().catch(() => {
        // Reconnect will be scheduled again in close handler
      });
    }, delay);
  }

  _notifyConnectionChange(connected) {
    this.handlers.connectionChange.forEach(h => h(connected));
  }

  _notifyDeviceStatusChange(online) {
    this.handlers.deviceStatusChange.forEach(h => h(online));
  }

  _notifyError(err) {
    this.handlers.error.forEach(h => h(err));
  }
}

// Export singleton instance
export const mqttClient = new MqttClient();
export { TOPICS, DEFAULT_BASE_TOPIC, DEFAULT_BROKER_URL };