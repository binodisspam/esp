/**
 * ESP32 LED Controller — Main Application
 * State machine, UI rendering, and MQTT integration
 */

import { mqttClient, TOPICS, DEFAULT_BASE_TOPIC, DEFAULT_BROKER_URL } from './mqtt-client.js';

// ============================================================================
// Configuration & Constants
// ============================================================================

const EFFECTS = [
  { id: 'manual', name: 'Manual', icon: '◻', capabilities: { color: true, brightness: true } },
  { id: 'breathing', name: 'Breathing', icon: '🌬', capabilities: { color: true, brightness: true } },
  { id: 'candle', name: 'Candle', icon: '🕯', capabilities: { color: false, brightness: false } },
  { id: 'fire', name: 'Fire', icon: '🔥', capabilities: { color: false, brightness: false } },
  { id: 'rainbow', name: 'Rainbow', icon: '🌈', capabilities: { color: false, brightness: true } },
  { id: 'ocean', name: 'Ocean', icon: '🌊', capabilities: { color: false, brightness: true } },
  { id: 'aurora', name: 'Aurora', icon: '✨', capabilities: { color: false, brightness: true } },
  { id: 'sunset', name: 'Sunset', icon: '🌅', capabilities: { color: false, brightness: true } },
  { id: 'strobe', name: 'Strobe', icon: '⚡', capabilities: { color: true, brightness: true } },
  { id: 'pulse', name: 'Pulse', icon: '💓', capabilities: { color: true, brightness: true } },
  { id: 'disco', name: 'Disco', icon: '🎪', capabilities: { color: false, brightness: true } },
];

const STORAGE_KEYS = {
  BASE_TOPIC: 'esp32_base_topic',
  BROKER_URL: 'esp32_broker_url',
};

// ============================================================================
// State
// ============================================================================

const state = {
  // Device state (from /state)
  power: true,
  color: [0, 120, 255],
  brightness: 70,
  mode: 'rainbow',
  speed: 50,

  // Sensor state (from /sensors)
  temperature: null,
  humidity: null,

  // Connection state
  mqttConnected: false,
  deviceOnline: false,

  // UI state
  pendingCommand: false,
  lastCommandTime: 0,
};

// ============================================================================
// DOM Elements
// ============================================================================

const els = {
  // Connection
  statusDot: document.getElementById('statusDot'),
  statusText: document.getElementById('statusText'),
  connectionStatus: document.getElementById('connectionStatus'),

  // Sensors
  tempValue: document.getElementById('tempValue'),
  humValue: document.getElementById('humValue'),

  // Controls
  powerOn: document.getElementById('powerOn'),
  powerOff: document.getElementById('powerOff'),
  colourPicker: document.getElementById('colourPicker'),
  colourHex: document.getElementById('colourHex'),
  colourLabel: document.getElementById('colourLabel'),
  colourHint: document.getElementById('colourHint'),
  brightnessSlider: document.getElementById('brightnessSlider'),
  brightnessValue: document.getElementById('brightnessValue'),
  brightnessHint: document.getElementById('brightnessHint'),
  effectGrid: document.getElementById('effectGrid'),
  speedSlider: document.getElementById('speedSlider'),
  speedValue: document.getElementById('speedValue'),
  pendingIndicator: document.getElementById('pendingIndicator'),

  // Offline banner
  offlineBanner: document.getElementById('offlineBanner'),

  // Settings
  advancedSettings: document.getElementById('advancedSettings'),
  baseTopicInput: document.getElementById('baseTopic'),
  mqttHostInput: document.getElementById('mqttHost'),
  reconnectBtn: document.getElementById('reconnectBtn'),
};

// ============================================================================
// Helpers
// ============================================================================

function rgbToHex(r, g, b) {
  return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('').toUpperCase();
}

function hexToRgb(hex) {
  const clean = hex.replace('#', '');
  const bigint = parseInt(clean, 16);
  return [(bigint >> 16) & 255, (bigint >> 8) & 255, bigint & 255];
}

function debounce(fn, delay) {
  let timeoutId;
  return (...args) => {
    clearTimeout(timeoutId);
    timeoutId = setTimeout(() => fn(...args), delay);
  };
}

function showPending(show) {
  state.pendingCommand = show;
  els.pendingIndicator.hidden = !show;
}

function updateConnectionUI() {
  const { mqttConnected, deviceOnline } = state;

  els.statusDot.classList.remove('connecting', 'connected', 'disconnected');

  if (!mqttConnected) {
    els.statusDot.classList.add('connecting');
    els.statusText.textContent = 'Connecting…';
  } else if (!deviceOnline) {
    els.statusDot.classList.add('disconnected');
    els.statusText.textContent = 'Device Offline';
  } else {
    els.statusDot.classList.add('connected');
    els.statusText.textContent = 'Connected';
  }
}

function updateOfflineBanner() {
  els.offlineBanner.hidden = state.deviceOnline;
}

// ============================================================================
// Render Functions
// ============================================================================

function renderSensors() {
  const { temperature, humidity } = state;

  els.tempValue.textContent = temperature !== null ? `${temperature} °C` : '-- °C';
  els.tempValue.classList.toggle('unknown', temperature === null);

  els.humValue.textContent = humidity !== null ? `${humidity} %` : '-- %';
  els.humValue.classList.toggle('unknown', humidity === null);
}

function renderPower() {
  const { power } = state;
  els.powerOn.setAttribute('aria-pressed', power);
  els.powerOff.setAttribute('aria-pressed', !power);
}

function renderColour() {
  const { color } = state;
  const hex = rgbToHex(...color);
  els.colourPicker.value = hex;
  els.colourHex.textContent = hex;
}

function renderBrightness() {
  const { brightness } = state;
  els.brightnessSlider.value = brightness;
  els.brightnessValue.textContent = `${brightness}%`;
}

function renderEffect() {
  const { mode } = state;

  // Clear and rebuild grid
  els.effectGrid.innerHTML = '';

  EFFECTS.forEach(effect => {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'effect-card';
    card.dataset.effect = effect.id;
    card.setAttribute('role', 'radio');
    card.setAttribute('aria-checked', effect.id === mode);

    const isActive = effect.id === mode;
    const canColor = effect.capabilities.color;
    const canBrightness = effect.capabilities.brightness;

    if (isActive) card.classList.add('active');
    // candle and fire are NOT disabled - they just have fixed color/brightness

    card.innerHTML = `
      <span class="effect-icon">${effect.icon}</span>
      <span class="effect-name">${effect.name}</span>
    `;

    card.addEventListener('click', () => {
      sendCommandImmediate({ mode: effect.id });
    });

    // Tooltip for effects with fixed color/brightness
    if (!canColor && !canBrightness) {
      card.title = 'This effect uses fixed colours and brightness';
    }

    els.effectGrid.appendChild(card);
  });
}

function renderSpeed() {
  const { speed } = state;
  els.speedSlider.value = speed;
  els.speedValue.textContent = speed;
}

function renderControlAvailability() {
  const { mode } = state;
  const effect = EFFECTS.find(e => e.id === mode);
  if (!effect) return;

  const { color: canColor, brightness: canBrightness } = effect.capabilities;

  // Colour picker - disabled if effect doesn't support color
  els.colourPicker.disabled = !canColor;
  els.colourHint.hidden = canColor;
  els.colourLabel.style.opacity = canColor ? '1' : '0.5';

  // Brightness slider - disabled if effect doesn't support brightness
  els.brightnessSlider.disabled = !canBrightness;
  els.brightnessHint.hidden = canBrightness;

  // Update brightness label opacity
  const brightnessLabel = els.brightnessSlider.closest('.control-group').querySelector('.control-label');
  if (brightnessLabel) {
    brightnessLabel.style.opacity = canBrightness ? '1' : '0.5';
  }
}

function renderAll() {
  renderSensors();
  renderPower();
  renderColour();
  renderBrightness();
  renderEffect();
  renderSpeed();
  renderControlAvailability();
  updateConnectionUI();
  updateOfflineBanner();
}

// ============================================================================
// Command Sending
// ============================================================================

// Debounced send for sliders and colour picker (300ms)
const sendCommandDebounced = debounce(async (command) => {
  await sendCommandInternal(command);
}, 300);

// Immediate send for power buttons and effect selection
async function sendCommandImmediate(command) {
  await sendCommandInternal(command);
}

// Core command sending logic
async function sendCommandInternal(command) {
  if (!state.mqttConnected || !state.deviceOnline) {
    console.warn('Cannot send command: not connected or device offline');
    return;
  }

  showPending(true);
  state.lastCommandTime = Date.now();

  try {
    await mqttClient.publishCommand(command);
    // Pending cleared by state confirmation in _checkPendingCommands
  } catch (err) {
    console.error('Command failed:', err);
    showPending(false);
  }
}

// Power buttons - immediate, with local state update
els.powerOn.addEventListener('click', () => {
  state.power = true;
  renderPower();
  sendCommandImmediate({ power: true });
});

els.powerOff.addEventListener('click', () => {
  state.power = false;
  renderPower();
  sendCommandImmediate({ power: false });
});

// Colour picker - debounced
els.colourPicker.addEventListener('input', (e) => {
  const rgb = hexToRgb(e.target.value);
  sendCommandDebounced({ color: rgb });
});

// Brightness slider - debounced with immediate UI feedback
els.brightnessSlider.addEventListener('input', (e) => {
  const val = parseInt(e.target.value, 10);
  state.brightness = val; // Immediate UI feedback
  renderBrightness();
  sendCommandDebounced({ brightness: val });
});

// Speed slider - debounced with immediate UI feedback
els.speedSlider.addEventListener('input', (e) => {
  const val = parseInt(e.target.value, 10);
  state.speed = val; // Immediate UI feedback
  renderSpeed();
  sendCommandDebounced({ speed: val });
});

// Reconnect button
els.reconnectBtn.addEventListener('click', () => {
  mqttClient.disconnect();
  mqttClient.connect();
});

// Settings: base topic change
els.baseTopicInput.addEventListener('change', (e) => {
  const topic = e.target.value.trim();
  if (topic && topic !== mqttClient.baseTopic) {
    localStorage.setItem(STORAGE_KEYS.BASE_TOPIC, topic);
    mqttClient.configure({ baseTopic: topic });
    mqttClient.disconnect();
    mqttClient.connect();
  }
});

// Settings: broker URL change
els.mqttHostInput.addEventListener('change', (e) => {
  const url = e.target.value.trim();
  if (url && url !== mqttClient.brokerUrl) {
    localStorage.setItem(STORAGE_KEYS.BROKER_URL, url);
    mqttClient.configure({ brokerUrl: url });
    mqttClient.disconnect();
    mqttClient.connect();
  }
});

// Load saved settings
function loadSettings() {
  const savedTopic = localStorage.getItem(STORAGE_KEYS.BASE_TOPIC);
  const savedBroker = localStorage.getItem(STORAGE_KEYS.BROKER_URL);

  if (savedTopic) {
    els.baseTopicInput.value = savedTopic;
    mqttClient.configure({ baseTopic: savedTopic });
  }
  if (savedBroker) {
    els.mqttHostInput.value = savedBroker;
    mqttClient.configure({ brokerUrl: savedBroker });
  }
}

// ============================================================================
// MQTT Event Handlers
// ============================================================================

function handleStateMessage(message) {
  try {
    const newState = JSON.parse(message.payload);

    // Clear pending on confirmation
    if (state.pendingCommand && Date.now() - state.lastCommandTime < 5000) {
      // Check if this state matches our last command
      let matches = true;
      for (const key of Object.keys(newState)) {
        if (state[key] !== undefined && newState[key] !== state[key]) {
          matches = false;
          break;
        }
      }
      if (matches) {
        showPending(false);
      }
    }

    // Update state
    Object.assign(state, {
      power: newState.power ?? state.power,
      color: newState.color ?? state.color,
      brightness: newState.brightness ?? state.brightness,
      mode: newState.mode ?? state.mode,
      speed: newState.speed ?? state.speed,
    });

    renderAll();
  } catch (err) {
    console.error('Failed to parse /state:', err);
  }
}

function handleSensorsMessage(message) {
  try {
    const sensors = JSON.parse(message.payload);
    state.temperature = sensors.temperature ?? null;
    state.humidity = sensors.humidity ?? null;
    renderSensors();
  } catch (err) {
    console.error('Failed to parse /sensors:', err);
  }
}

function handleDeviceStatusChange(online) {
  state.deviceOnline = online;
  updateConnectionUI();
  updateOfflineBanner();

  if (online) {
    // Device came online - wait for fresh /state (already subscribed)
    // The retained /state will arrive shortly, or a fresh one on next publish
  } else {
    // Device went offline - keep last known state but disable controls
    renderControlAvailability();
  }
}

function handleConnectionChange(connected) {
  state.mqttConnected = connected;
  updateConnectionUI();

  if (!connected) {
    state.deviceOnline = false;
    updateOfflineBanner();
  }
}

function handleError(err) {
  console.error('MQTT error:', err);
}

// ============================================================================
// Initialization
// ============================================================================

async function init() {
  // Load saved settings
  loadSettings();

  // Register MQTT handlers
  mqttClient.onConnectionChange(handleConnectionChange);
  mqttClient.onDeviceStatusChange(handleDeviceStatusChange);
  mqttClient.onError(handleError);

  mqttClient.subscribe(TOPICS.STATE, handleStateMessage);
  mqttClient.subscribe(TOPICS.SENSORS, handleSensorsMessage);
  mqttClient.subscribe(TOPICS.STATUS, () => {}); // Handled via deviceStatusChange

  // Initial render (with defaults)
  renderAll();

  // Connect
  try {
    await mqttClient.connect();
  } catch (err) {
    console.error('Initial connection failed:', err);
    // Reconnection handled by mqtt-client
  }
}

// Start
init();