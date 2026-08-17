/**
 * Audio Webview Manager - SpatialCode
 *
 * Manages the hidden webview panel that serves as the Digital Signal
 * Processing (DSP) engine. The webview runs in a browser context and
 * uses the Web Audio API for 3D spatial audio synthesis.
 *
 * Communication flow:
 *   Extension Host (Node.js)
 *     -> postMessage() -> Hidden Webview (Browser / Web Audio API)
 *
 * The webview is created once and kept alive with retainContextWhenHidden
 * so it continues processing audio even when not in focus.
 */

import * as vscode from 'vscode';
import type {
  AudioCueMessage,
  OutlineEntry,
  ReadSegment,
  WebviewResponseMessage,
} from './types';

/**
 * Manages the lifecycle of the hidden audio webview panel.
 */
export class AudioWebviewManager {
  private panel: vscode.WebviewPanel | undefined;
  private readonly extensionUri: vscode.Uri;
  private readonly logger: ((message: string) => void) | undefined;
  private ready = false;
  /** Track panel disposal ourselves — WebviewPanel has no 'disposed' property. */
  private panelDisposed = false;
  /**
   * Invoked the moment the webview reports itself ready, so the extension
   * host can (re)push speech/tone settings that may have been posted too
   * early — the webview's message listener only exists once its script
   * has loaded, and any message sent before that would be lost.
   */
  private readonly onAudioReady: (() => void) | undefined;
  /**
   * Invoked with the speech-state payload from the webview (e.g.
   * 'unavailable' when the system has no text-to-speech at all).
   */
  private readonly onSpeechState: ((payload: string) => void) | undefined;
  /** Installed TTS voice names reported by the webview (for List Voices). */
  private voices: string[] = [];

  constructor(
    extensionUri: vscode.Uri,
    logger?: (message: string) => void,
    onAudioReady?: () => void,
    onSpeechState?: (payload: string) => void
  ) {
    this.extensionUri = extensionUri;
    this.logger = logger;
    this.onAudioReady = onAudioReady;
    this.onSpeechState = onSpeechState;
  }

  /** Route a message through the optional logger (or console if none). */
  private log(message: string): void {
    if (this.logger) {
      this.logger(message);
    } else {
      console.log(`[SpatialCode] ${message}`);
    }
  }

  /**
   * Bring the hidden audio panel to the foreground.
   * Used when the browser blocks autoplay: the user must click the
   * "Enable Audio" prompt inside the webview to grant the required
   * user gesture, so we reveal the panel for them.
   */
  reveal(): void {
    if (!this.panel || this.panelDisposed) return;
    this.panel.reveal(vscode.ViewColumn.One, true);
  }

  /**
   * Create (or reveal) the hidden audio webview panel.
   * The panel is created in the first editor column to ensure it's
   * properly initialized, but it won't be shown to the user.
   */
  createOrShow(): void {
    if (this.panel && !this.panelDisposed) {
      return;
    }

    // Create a webview panel with a unique view type
    this.panel = vscode.window.createWebviewPanel(
      'spatialCode.audioDsp',
      'SpatialCode Audio Engine',
      {
        viewColumn: vscode.ViewColumn.One,
        preserveFocus: true,
      },
      {
        // Keep the webview alive even when hidden
        retainContextWhenHidden: true,
        // Enable JavaScript in the webview
        enableScripts: true,
        // Restrict to local content only (no network access needed)
        localResourceRoots: [
          vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview'),
        ],
      }
    );

    // Reset disposal flag since we have a fresh panel
    this.panelDisposed = false;

    // Set the HTML content (loads the bundled audio engine JS)
    this.panel.webview.html = this.getWebviewContent();

    // Listen for messages from the webview
    this.panel.webview.onDidReceiveMessage(
      (message: WebviewResponseMessage) => {
        this.handleWebviewMessage(message);
      }
    );

    // Handle disposal
    this.panel.onDidDispose(() => {
      this.panel = undefined;
      this.panelDisposed = true;
      this.ready = false;
    });

    console.log('[SpatialCode] Audio webview panel created');
  }

  /**
   * Send an audio cue to the webview for playback.
   * @param cue - The audio cue message with scope depth and node info.
   */
  postCue(cue: AudioCueMessage): void {
    if (!this.panel || this.panelDisposed) return;

    try {
      this.panel.webview.postMessage(cue);
    } catch (error) {
      console.error('[SpatialCode] Failed to post cue to webview:', error);
    }
  }

  /**
   * Send a control message to the webview (e.g. 'init-audio', 'set-volume').
   * These are separate from audio cues and control the audio engine lifecycle.
   * @param type - The message type string that the webview listener handles.
   * @param payload - Optional string payload.
   */
  postControlMessage(type: string, payload?: string): void {
    if (!this.panel || this.panelDisposed) return;

    try {
      this.panel.webview.postMessage({ type, payload });
    } catch (error) {
      console.error(`[SpatialCode] Failed to post control message '${type}':`, error);
    }
  }

  /**
   * Ask the webview to speak the given text using its local speech
   * synthesizer (Web Speech API — free, offline, no external calls).
   */
  postSpeech(text: string): void {
    this.postControlMessage('speak', text);
  }

  /**
   * Send a structure-aware read script (ordered spoken segments with
   * nesting depths) to the webview for sequential narration.
   * @param segments - The block-by-block spoken segments.
   * @param intro    - Optional line spoken before the blocks (e.g. the
   *                   tour header "File tour, 12 blocks in this file").
   */
  postReadScript(segments: ReadSegment[], intro?: string): void {
    if (!this.panel || this.panelDisposed) return;
    try {
      this.panel.webview.postMessage({ type: 'read-script', segments, intro });
    } catch (error) {
      console.error('[SpatialCode] Failed to post read script:', error);
    }
  }

  /**
   * Send a file outline to the webview to play as an audio-map flyover
   * (spatial tones + spoken names in reading order).
   */
  postMap(entries: OutlineEntry[]): void {
    if (!this.panel || this.panelDisposed) return;
    try {
      this.panel.webview.postMessage({ type: 'play-map', entries });
    } catch (error) {
      console.error('[SpatialCode] Failed to post audio map:', error);
    }
  }

  /**
   * Handle messages received from the webview.
   */
  private handleWebviewMessage(message: WebviewResponseMessage): void {
    switch (message.type) {
      case 'audio-ready':
        this.ready = true;
        this.log(`Audio engine ready: ${message.payload ?? ''}`);
        // The webview is now guaranteed to be listening — re-push settings
        // so nothing posted before the script loaded is silently lost.
        this.onAudioReady?.();
        break;
      case 'audio-error':
        this.log(`ERROR: Audio engine error: ${message.payload ?? ''}`);
        break;
      case 'audio-state':
        this.log(`Audio engine state: ${message.payload ?? ''}`);
        break;
      case 'voices': {
        // Names of the installed TTS voices (JSON string array).
        try {
          const parsed = JSON.parse(message.payload ?? '[]') as unknown;
          this.voices = Array.isArray(parsed)
            ? parsed.filter((v): v is string => typeof v === 'string')
            : [];
        } catch {
          this.voices = [];
        }
        this.log(`TTS voices reported: ${this.voices.length}`);
        break;
      }
      case 'speech-state':
        this.log(`Speech state: ${message.payload ?? ''}`);
        this.onSpeechState?.(message.payload ?? '');
        break;
    }
  }

  /**
   * Check if the audio engine has reported itself as ready.
   */
  get isAudioReady(): boolean {
    return this.ready;
  }

  /**
   * Names of the text-to-speech voices reported by the webview, as heard
   * by the system. Empty until the webview has loaded and reported them.
   */
  get availableVoices(): string[] {
    return this.voices;
  }

  /**
   * Generate the HTML content for the hidden webview.
   * Loads the bundled audio engine JavaScript.
   */
  private getWebviewContent(): string {
    // Get the local URI for the bundled webview script
    const scriptUri = this.panel!.webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview', 'index.js')
    );

    // Generate a CSP (Content Security Policy) nonce
    const nonce = this.getNonce();

    return /* html */ `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />

  <!-- Content Security Policy: only allow the bundled script and inline styles -->
  <meta
    http-equiv="Content-Security-Policy"
    content="default-src 'none';
           script-src 'nonce-${nonce}';
           style-src 'unsafe-inline';
           connect-src 'none';
           img-src 'none';"
  />

  <title>SpatialCode Audio Engine</title>

  <style nonce="${nonce}">
    /* Hidden webview - minimal UI for the audio engine status */
    body {
      background-color: #1e1e1e;
      color: #cccccc;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      font-size: 12px;
      padding: 8px;
      margin: 0;
      user-select: none;
    }

    .status {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 4px 0;
    }

    .indicator {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background-color: #555;
      transition: background-color 0.3s ease;
    }

    .indicator.active {
      background-color: #4ecdc4;
    }

    .indicator.error {
      background-color: #ff6b6b;
    }

    .label {
      color: #888;
      letter-spacing: 0.5px;
    }

    #depth-display {
      font-variant-numeric: tabular-nums;
      color: #4ecdc4;
      font-weight: 600;
    }

    .enable-prompt {
      display: none;
      margin-top: 8px;
      padding: 8px 12px;
      background: linear-gradient(135deg, #2a2a2a, #333);
      border: 1px solid #4ecdc4;
      border-radius: 6px;
      cursor: pointer;
      transition: all 0.2s ease;
      font-size: 12px;
      color: #ccc;
      text-align: center;
    }

    .enable-prompt:hover {
      background: linear-gradient(135deg, #333, #3a3a3a);
      border-color: #6ee7de;
      transform: translateY(-1px);
    }

    .enable-prompt .icon {
      color: #4ecdc4;
      margin-right: 6px;
    }
  </style>
</head>
<body>
  <div class="status">
    <span class="indicator" id="audio-indicator"></span>
    <span class="label">Spatial Audio</span>
    <span id="depth-display">—</span>
  </div>

  <div class="enable-prompt" id="enable-prompt">
    <span class="icon">🎧</span>
    Click to Enable 3D Spatial Audio
  </div>

  <!-- Load the bundled audio engine script -->
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }

  /**
   * Generate a cryptographic nonce for CSP.
   */
  private getNonce(): string {
    let text = '';
    const possible =
      'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    for (let i = 0; i < 64; i++) {
      text += possible.charAt(Math.floor(Math.random() * possible.length));
    }
    return text;
  }

  /**
   * Dispose of the webview panel and clean up resources.
   */
  dispose(): void {
    if (this.panel && !this.panelDisposed) {
      this.panel.dispose();
    }
    this.panel = undefined;
    this.panelDisposed = true;
    this.ready = false;
    console.log('[SpatialCode] Audio webview disposed');
  }
}
