// Recording a spoken note or question, and playing a clip. Uses expo-audio.

import { useCallback, useRef } from "react";
import {
  AudioQuality,
  IOSOutputFormat,
  RecordingPresets,
  createAudioPlayer,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState,
  type AudioPlayer,
  type RecordingOptions,
} from "expo-audio";

/** Speech-sized AAC in an MP4 container: mono, 16 kHz, about 4 kB per second. */
const SPEECH_RECORDING: RecordingOptions = {
  ...RecordingPresets.HIGH_QUALITY,
  extension: ".m4a",
  sampleRate: 16000,
  numberOfChannels: 1,
  bitRate: 32000,
  android: { outputFormat: "mpeg4", audioEncoder: "aac" },
  ios: { ...RecordingPresets.HIGH_QUALITY.ios, outputFormat: IOSOutputFormat.MPEG4AAC, audioQuality: AudioQuality.MEDIUM },
};
export const RECORDING_MIME = "audio/mp4";
/** The screens stop a recording after this long. */
export const MAX_RECORDING_SECONDS = 60;

export interface Recording {
  uri: string;
  seconds: number;
  mimeType: string;
}

export function useVoiceRecorder() {
  const recorder = useAudioRecorder(SPEECH_RECORDING);
  const state = useAudioRecorderState(recorder, 250);
  const starting = useRef(false);
  // The polled state above can lag by a quarter of a second; this is exact.
  const active = useRef(false);

  const start = useCallback(async () => {
    if (starting.current || recorder.isRecording) return;
    starting.current = true;
    try {
      const permission = await requestRecordingPermissionsAsync();
      if (!permission.granted) throw new Error("Microphone permission was not given. Allow it in the phone's settings to record.");
      stopPlayback();
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      recorder.record();
      active.current = true;
    } finally {
      starting.current = false;
    }
  }, [recorder]);

  /** Stops and returns the recording, or null when nothing usable was recorded. */
  const stop = useCallback(async (): Promise<Recording | null> => {
    const seconds = recorder.currentTime;
    active.current = false;
    try {
      await recorder.stop();
    } catch {
      return null;
    } finally {
      await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => {});
    }
    const uri = recorder.uri;
    if (!uri || seconds < 0.4) return null;
    return { uri, seconds, mimeType: RECORDING_MIME };
  }, [recorder]);

  /** True from the moment recording starts until stop is called, without the polling delay. */
  const isActive = useCallback(() => active.current, []);

  return { start, stop, isActive, isRecording: state.isRecording, seconds: state.durationMillis / 1000 };
}

// ---- Playback: one clip at a time ----------------------------------------------------------------

let current: { player: AudioPlayer; finish: () => void } | null = null;

export function stopPlayback(): void {
  current?.finish();
}

/** Plays an audio file. `onEnd` runs once, when the clip ends or is stopped. */
export async function playFile(uri: string, onEnd?: () => void): Promise<void> {
  stopPlayback();
  await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true });
  const player = createAudioPlayer(uri);
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    if (current?.player === player) current = null;
    try {
      player.pause();
      player.remove();
    } catch {
      // The player was already released.
    }
    onEnd?.();
  };
  player.addListener("playbackStatusUpdate", (status) => {
    if (status.didJustFinish) finish();
  });
  current = { player, finish };
  player.play();
}
