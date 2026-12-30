//! Speech to text by macOS, on this computer only: without a model for it here, nothing is recognised, and no
//! sound is ever sent anywhere. The microphone is on between `speech_start` and `speech-ended`.
//!
//! Everything of Apple's is used on the main thread, except the sound itself, which arrives on a thread of its own.

use block2::RcBlock;
use objc2::exception::catch;
use objc2::rc::Retained;
use objc2::runtime::Bool;
use objc2::AllocAnyThread;
use objc2_av_foundation::{AVCaptureDevice, AVMediaTypeAudio};
use objc2_avf_audio::{AVAudioEngine, AVAudioPCMBuffer, AVAudioTime};
use objc2_foundation::{NSArray, NSError, NSLocale, NSString};
use objc2_speech::{
    SFSpeechAudioBufferRecognitionRequest, SFSpeechRecognitionResult, SFSpeechRecognitionTask, SFSpeechRecognizer,
    SFSpeechRecognizerAuthorizationStatus,
};
use std::cell::RefCell;
use std::panic::AssertUnwindSafe;
use std::ptr::NonNull;
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

const LANGUAGE: &str = "en-US";
/// A pause this long means: done.
const SILENCE: Duration = Duration::from_millis(2_500);
const NOTHING_SAID: Duration = Duration::from_secs(10);
/// However much is said, for example by a radio.
const LONGEST: Duration = Duration::from_secs(180);
/// The last words can come a little after the sound ends.
const LAST_WORDS: Duration = Duration::from_secs(2);

/// A pause this long comes before a new beginning. Corrections follow each other faster.
const BREAK: Duration = Duration::from_millis(700);

/// The window numbers its sessions, always upwards, so a late start can't bring back one that was cancelled.
static NEWEST: AtomicU64 = AtomicU64::new(0);
/// Every session up to this one is over.
static OVER: AtomicU64 = AtomicU64::new(0);

thread_local! {
    /// On the main thread only.
    static ACTIVE: RefCell<Option<Listening>> = const { RefCell::new(None) };
}

struct Listening {
    session: u64,
    engine: Retained<AVAudioEngine>,
    request: Retained<SFSpeechAudioBufferRecognitionRequest>,
    task: Retained<SFSpeechRecognitionTask>,
    _recognizer: Retained<SFSpeechRecognizer>,
    heard: Heard,
    started: Instant,
    last_change: Instant,
    /// Set when the microphone was turned off.
    closed: Option<Instant>,
}

/// After a pause the recogniser can begin anew and forget what was said before. This keeps it.
#[derive(Default)]
struct Heard {
    before: String,
    current: String,
}

impl Heard {
    /// True when it changed anything.
    fn update(&mut self, text: &str, pause: Duration) -> bool {
        if text.is_empty() || text == self.current {
            return false;
        }
        if pause >= BREAK && began_anew(&self.current, text) {
            self.before = self.all();
        }
        self.current = text.to_owned();
        true
    }

    fn all(&self) -> String {
        [self.before.as_str(), self.current.as_str()].into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" ")
    }
}

/// A correction keeps most words. In doubt both are kept, because the owner sees the text before anything happens.
fn began_anew(before: &str, now: &str) -> bool {
    let words = |text: &str| -> Vec<String> {
        text.split_whitespace().map(|word| word.to_lowercase().trim_matches(|c: char| !c.is_alphanumeric()).to_owned()).collect()
    };
    let (before, mut now) = (words(before), words(now));
    let kept = before.iter().filter(|word| now.iter().position(|other| other == *word).map(|at| now.swap_remove(at)).is_some()).count();
    kept * 2 < before.len()
}

#[derive(Clone, serde::Serialize)]
struct Text {
    session: u64,
    text: String,
}

#[derive(Clone, serde::Serialize)]
struct Ended {
    session: u64,
    text: String,
    error: Option<String>,
}

/// Turns the microphone on, after asking the owner the first time. `names` are words to expect. The `speech-text` and
/// `speech-ended` events carry the session's number.
#[tauri::command]
pub async fn speech_start(app: AppHandle, session: u64, names: Vec<String>) -> Result<(), String> {
    NEWEST.fetch_max(session, Ordering::SeqCst);
    let handle = app.clone();
    app.run_on_main_thread(move || {
        if is_current(session) {
            close(None);
            ask_for_speech(handle, session, names);
        }
    })
    .map_err(|err| err.to_string())
}

/// Turns the microphone off. What was said still arrives.
#[tauri::command]
pub async fn speech_stop(app: AppHandle, session: u64) -> Result<(), String> {
    let handle = app.clone();
    app.run_on_main_thread(move || {
        if ACTIVE.with_borrow(|active| active.as_ref().is_some_and(|listening| listening.session == session)) {
            turn_off();
        } else {
            cancel_session(&handle, session); // It did not get to listen yet.
        }
    })
    .map_err(|err| err.to_string())
}

/// Turns the microphone off and forgets what was said.
#[tauri::command]
pub async fn speech_cancel(app: AppHandle, session: u64) -> Result<(), String> {
    cancel_session(&app, session);
    Ok(())
}

pub fn cancel(app: &AppHandle) {
    cancel_session(app, NEWEST.load(Ordering::SeqCst));
}

/// Also one that has not begun yet, or still waits for the owner's permission.
fn cancel_session(app: &AppHandle, session: u64) {
    if OVER.fetch_max(session, Ordering::SeqCst) >= session {
        return;
    }
    let _ = app.emit_to("main", "speech-ended", Ended { session, text: String::new(), error: None });
    let _ = app.run_on_main_thread(move || {
        if ACTIVE.with_borrow(|active| active.as_ref().is_some_and(|listening| listening.session <= session)) {
            close(None);
        }
    });
}

fn is_current(session: u64) -> bool {
    NEWEST.load(Ordering::SeqCst) == session && OVER.load(Ordering::SeqCst) < session
}

fn is_on_screen(app: &AppHandle) -> bool {
    app.get_webview_window("main").is_some_and(|window| window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(true))
}

fn ask_for_speech(app: AppHandle, session: u64, names: Vec<String>) {
    let answered = RcBlock::new(move |status: SFSpeechRecognizerAuthorizationStatus| {
        let (handle, names) = (app.clone(), names.clone());
        let _ = app.run_on_main_thread(move || {
            if !is_current(session) {
                return;
            }
            if status == SFSpeechRecognizerAuthorizationStatus::Authorized {
                ask_for_microphone(handle, session, names);
            } else {
                fail(&handle, session, "Allow Project Control Center in System Settings, Privacy & Security, Speech Recognition.");
            }
        });
    });
    unsafe { SFSpeechRecognizer::requestAuthorization(&answered) };
}

fn ask_for_microphone(app: AppHandle, session: u64, names: Vec<String>) {
    let Some(audio) = (unsafe { AVMediaTypeAudio }) else { return fail(&app, session, "This Mac offers no microphone.") };
    let answered = RcBlock::new(move |allowed: Bool| {
        let (handle, names) = (app.clone(), names.clone());
        let _ = app.run_on_main_thread(move || {
            if !is_current(session) {
                return;
            }
            if !allowed.as_bool() {
                return fail(&handle, session, "Allow Project Control Center in System Settings, Privacy & Security, Microphone.");
            }
            match listen(&handle, session, &names) {
                Ok(()) => watch(handle, session),
                Err(problem) => fail(&handle, session, &problem),
            }
        });
    });
    unsafe { AVCaptureDevice::requestAccessForMediaType_completionHandler(audio, &answered) };
}

fn listen(app: &AppHandle, session: u64, names: &[String]) -> Result<(), String> {
    let locale = NSLocale::initWithLocaleIdentifier(NSLocale::alloc(), &NSString::from_str(LANGUAGE));
    let recognizer = unsafe { SFSpeechRecognizer::initWithLocale(SFSpeechRecognizer::alloc(), &locale) }
        .filter(|recognizer| unsafe { recognizer.supportsOnDeviceRecognition() && recognizer.isAvailable() })
        .ok_or("This Mac can't recognise English by itself yet. Turn on Dictation for English (US) in System Settings, Keyboard, and wait for the download.")?;
    let request = unsafe { SFSpeechAudioBufferRecognitionRequest::new() };
    let names: Vec<_> = names.iter().map(|name| NSString::from_str(name)).collect();
    unsafe {
        request.setRequiresOnDeviceRecognition(true);
        request.setShouldReportPartialResults(true);
        request.setAddsPunctuation(true);
        request.setContextualStrings(&NSArray::from_retained_slice(&names));
    }

    let engine = unsafe { AVAudioEngine::new() };
    let sound = request.clone();
    let on_sound = RcBlock::new(move |buffer: NonNull<AVAudioPCMBuffer>, _: NonNull<AVAudioTime>| unsafe {
        sound.appendAudioPCMBuffer(buffer.as_ref());
    });
    // Apple's audio code throws instead of returning an error, for example when a headset is unplugged right now.
    let started = catch(AssertUnwindSafe(|| unsafe {
        let input = engine.inputNode();
        let format = input.outputFormatForBus(0);
        if format.sampleRate() == 0.0 || format.channelCount() == 0 {
            return Err("No microphone was found.".to_owned());
        }
        input.installTapOnBus_bufferSize_format_block(0, 1_024, Some(&format), RcBlock::as_ptr(&on_sound));
        engine.prepare();
        engine.startAndReturnError().map_err(|err| err.localizedDescription().to_string())
    }));
    started.unwrap_or_else(|_| Err("The microphone could not be started.".into()))?;

    let handle = app.clone();
    let on_result = RcBlock::new(move |result: *mut SFSpeechRecognitionResult, error: *mut NSError| {
        // Both are Apple's to keep and only valid in here.
        let (text, is_final) = match unsafe { result.as_ref() } {
            Some(result) => unsafe { (result.bestTranscription().formattedString().to_string(), result.isFinal()) },
            None => (String::new(), false),
        };
        let problem = unsafe { error.as_ref() }.map(|error| error.localizedDescription().to_string());
        let app = handle.clone();
        let _ = handle.run_on_main_thread(move || on_text(&app, session, &text, is_final, problem));
    });
    let task = unsafe { recognizer.recognitionTaskWithRequest_resultHandler(&request, &on_result) };
    let now = Instant::now();
    let listening = Listening { session, engine, request, task, _recognizer: recognizer, heard: Heard::default(), started: now, last_change: now, closed: None };
    ACTIVE.set(Some(listening));
    Ok(())
}

fn on_text(app: &AppHandle, session: u64, text: &str, is_final: bool, problem: Option<String>) {
    let (changed, all) = ACTIVE.with_borrow_mut(|active| match active {
        Some(listening) if listening.session == session => {
            let changed = listening.heard.update(text, listening.last_change.elapsed());
            if changed {
                listening.last_change = Instant::now();
            }
            (changed, Some(listening.heard.all()))
        }
        _ => (false, None),
    });
    let Some(all) = all else { return };
    if is_final || problem.is_some() {
        // Silence is reported as an error too. With words there is no problem.
        let error = if all.is_empty() { Some(problem.map_or_else(|| "Nothing was heard.".into(), |problem| format!("Nothing was understood. {problem}"))) } else { None };
        close(Some((app, error)));
    } else if changed {
        let _ = app.emit_to("main", "speech-text", Text { session, text: all });
    }
}

/// Ends the session after a pause.
fn watch(app: AppHandle, session: u64) {
    thread::spawn(move || {
        while is_current(session) {
            thread::sleep(Duration::from_millis(200));
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || {
                if !is_on_screen(&handle) {
                    return cancel_session(&handle, session); // Hidden or minimised: nobody sees that it listens.
                }
                let (is_done, is_over) = ACTIVE.with_borrow(|active| {
                    let Some(listening) = active.as_ref().filter(|listening| listening.session == session) else { return (false, false) };
                    if let Some(closed) = listening.closed {
                        return (false, closed.elapsed() > LAST_WORDS);
                    }
                    let pause = if listening.heard.all().is_empty() { NOTHING_SAID } else { SILENCE };
                    (listening.last_change.elapsed() > pause || listening.started.elapsed() > LONGEST, false)
                });
                if is_done {
                    turn_off();
                } else if is_over {
                    close(Some((&handle, None)));
                }
            });
        }
    });
}

/// Turns the microphone off, once. Apple's code runs after the borrow ended, because it could call back at once.
fn turn_off() {
    let open = ACTIVE.with_borrow_mut(|active| {
        let listening = active.as_mut().filter(|listening| listening.closed.is_none())?;
        listening.closed = Some(Instant::now());
        Some((listening.engine.clone(), listening.request.clone()))
    });
    let Some((engine, request)) = open else { return };
    let _ = catch(AssertUnwindSafe(|| unsafe {
        engine.stop();
        engine.inputNode().removeTapOnBus(0);
        request.endAudio();
    }));
}

/// Ends the current session, if there is one. With `report` the window is told.
fn close(report: Option<(&AppHandle, Option<String>)>) {
    turn_off();
    let Some(listening) = ACTIVE.take() else { return };
    unsafe { listening.task.cancel() };
    let Some((app, error)) = report else { return };
    let text = listening.heard.all();
    let error = error.or_else(|| text.is_empty().then(|| "Nothing was heard.".into()));
    end(app, Ended { session: listening.session, text, error });
}

fn fail(app: &AppHandle, session: u64, problem: &str) {
    if is_current(session) {
        end(app, Ended { session, text: String::new(), error: Some(problem.to_owned()) });
    }
}

fn end(app: &AppHandle, ended: Ended) {
    OVER.fetch_max(ended.session, Ordering::SeqCst); // Also ends the thread that watches it.
    let _ = app.emit_to("main", "speech-ended", ended);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hear(parts: &[(&str, u64)]) -> String {
        let mut heard = Heard::default();
        for (text, pause) in parts {
            heard.update(text, Duration::from_millis(*pause));
        }
        heard.all()
    }

    #[test]
    fn keeps_what_was_said_before_a_pause() {
        assert_eq!(hear(&[("tell Ada", 0), ("Tell Ada to fix the test", 900), ("Tell Ada to fix the tests.", 900), ("", 900)]), "Tell Ada to fix the tests.");
        assert_eq!(hear(&[("Tell Ada to fix it", 0), ("and then", 900), ("and then commit", 100)]), "Tell Ada to fix it and then commit");
        assert_eq!(hear(&[("Don't", 0), ("deploy to production", 1_200)]), "Don't deploy to production");
        assert_eq!(hear(&[("Tell Ada not to deploy", 0), ("tell", 800), ("tell Grace too", 100)]), "Tell Ada not to deploy tell Grace too");
    }

    #[test]
    fn replaces_quick_corrections() {
        assert_eq!(hear(&[("I", 0), ("Ada", 100), ("Ada fix it", 200)]), "Ada fix it");
    }
}
