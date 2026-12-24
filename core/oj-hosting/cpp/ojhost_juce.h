/*
 * ojhost_juce.h — the small `extern "C"` ABI between the Rust crate and the
 * bundled JUCE 8 plugin host (VST3, AU on macOS, VST2 when owner-provisioned).
 * This is the only boundary C++ crosses in Openjammer; everything above it is
 * Rust (`src/backend/juce.rs` declares these by hand).
 *
 * Rules:
 *   - Plain C types only, opaque handles.
 *   - Strings the C++ side returns are owned by it: a probe's until
 *     `ojhost_free_probe`, an error until the next call on the same thread.
 *   - JUCE runs one process-wide host, made on first use and never torn down.
 *     The thread that first calls in becomes JUCE's message thread; every call
 *     marked [main] must come from it. `oj-plughost` calls them all from its
 *     main thread, which also runs `ojhost_idle`.
 *   - [audio] calls (`ojhost_process*`, `ojhost_queue_*`, `ojhost_take_gestures`)
 *     make no memory and take no lock that the main thread can hold for long:
 *     `ojhost_prepare` sizes everything they use.
 *
 * Licensing: JUCE 8 is used under the AGPLv3; JUCE's VST3 hosting compiles the
 * Steinberg VST3 SDK it bundles. See core/oj-hosting/README.md.
 */
#ifndef OJHOST_JUCE_H
#define OJHOST_JUCE_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Binary format tags, kept numerically in sync with `juce.rs`. */
typedef enum OjPluginFormat {
    OJ_FORMAT_VST2 = 0,
    OJ_FORMAT_VST3 = 1,
    OJ_FORMAT_CLAP = 2, /* never hosted by JUCE: CLAP goes through clack */
    OJ_FORMAT_AU = 3,   /* macOS only */
} OjPluginFormat;

/* Parameter flags, with CLAP's bit values so that both backends describe a
 * parameter the same way. */
enum {
    OJ_PARAM_STEPPED = 1 << 0,
    OJ_PARAM_HIDDEN = 1 << 2,
    OJ_PARAM_BYPASS = 1 << 4,
};

typedef struct OjHostedParam {
    uint32_t id;           /* the format's stable id (VST3 ParamID, AU parameter id), else the index */
    const char* name;
    const char* unit;      /* the plugin's label; meaningful only for its own text, not for 0..1 */
    uint32_t flags;        /* OJ_PARAM_* */
    double default_value;  /* the value it has when loaded, normalised (0..1, as every value here) */
} OjHostedParam;

/* One plugin in a file. */
typedef struct OjPluginDesc {
    const char* identity;   /* the format's own id: VST3 class hash in hex, AU type/subtype/maker */
    const char* name;
    const char* vendor;
    const char* category;   /* VST3 sub-categories split by '|', or JUCE's AU type name */
    const char* version;
    OjPluginFormat format;
    int32_t is_instrument;
    int32_t accepts_midi;
    int32_t makes_midi;
    int32_t has_editor;
    uint16_t main_in;       /* channels of the main input and output bus */
    uint16_t main_out;
    uint16_t total_in;      /* channels on every enabled bus (the host enables only the main ones) */
    uint16_t total_out;
    uint32_t param_count;
    const OjHostedParam* params;
    uint32_t latency_samples;
} OjPluginDesc;

typedef struct OjProbeResult {
    OjPluginDesc* items;
    size_t count;
} OjProbeResult;

typedef struct OjPlugin OjPlugin; /* one loaded plugin */

/* A change the plugin made to a parameter itself (its editor, its own
 * automation), in the order it made them: 0 begin, 1 adjust, 2 end. */
typedef struct OjGesture {
    uint32_t kind;
    uint32_t index;
    double value; /* normalised, for an adjust */
    double was;   /* for an adjust: the value before it */
} OjGesture;

/* [main] Every plugin in the file or bundle `path` of `format`, with its
 * parameters, as an instance of it reports them. `err` gets why when the
 * file holds none this host can open. Free with `ojhost_free_probe`. */
OjProbeResult ojhost_probe(const char* path, OjPluginFormat format, const char** err);
void ojhost_free_probe(OjProbeResult result);

/* [main] Load the plugin of `identity` (a probe's `OjPluginDesc.identity`)
 * in `path`; when `identity` is empty or names none there, the one named
 * `name` by `vendor` (the only one there when no name matches). Only its main
 * buses are enabled. */
OjPlugin* ojhost_load(const char* path, OjPluginFormat format, const char* identity,
                      const char* name, const char* vendor, const char** err);

/* [main] Bind to a rate and a largest block, and start. Sizes all the
 * scratch the audio calls use. Returns 1 when the plugin is running. */
int32_t ojhost_prepare(OjPlugin* plugin, double sample_rate, int32_t max_block);

/* [main] Stop; `ojhost_prepare` starts it again. */
void ojhost_release(OjPlugin* plugin);

/* [audio] A parameter's next value (normalised), taken at the start of the
 * next block. */
void ojhost_queue_param(OjPlugin* plugin, uint32_t index, float value);

/* [audio] A MIDI 1.0 message on `frame` of the next block. */
void ojhost_queue_midi(OjPlugin* plugin, int32_t frame, uint8_t status, uint8_t data1, uint8_t data2);

/* [audio] The next of the short MIDI 1.0 messages the plugin made in the block
 * processed last: 1 and the message, or 0 when there are no more. */
int32_t ojhost_next_midi(OjPlugin* plugin, int32_t* frame, uint8_t message[3]);

/* Where the song is on the first frame of a block: its tempo in quarter notes a
 * minute, the quarter notes and frames since its start, the bar it is in (0 for
 * the first), the quarter note that bar starts on, and its meter: 3 and 4 for
 * 3/4. */
typedef struct OjSong {
    double bpm;
    double beats;
    int64_t frame;
    double bar_start;
    int32_t bar;
    int32_t per_bar;
    int32_t unit;
    int32_t playing;
} OjSong;

/* [audio] Where the song is in the next block, or NULL when nothing keeps
 * time. */
void ojhost_song(OjPlugin* plugin, const OjSong* song);

/* [audio] Render `nframes` (at most the prepared block) from the inputs into
 * the outputs, with what was queued. Channels beyond the plugin's are silent. */
void ojhost_process(OjPlugin* plugin, const float* const* inputs, int32_t in_channels,
                    float* const* outputs, int32_t out_channels, int32_t nframes);

typedef enum OjProcessStatus {
    OJ_PROCESS_OK = 0,
    OJ_PROCESS_FAULT = 1, /* the plugin crashed; outputs were silenced */
} OjProcessStatus;

/* [audio] `ojhost_process` behind a fault boundary (SEH on Windows, a signal
 * guard elsewhere) around the plugin's own call. On OJ_PROCESS_FAULT the
 * caller must never call the plugin again. `oj-plughost` does
 * not use this, as its process is the boundary. */
int32_t ojhost_process_guarded(OjPlugin* plugin, const float* const* inputs, int32_t in_channels,
                               float* const* outputs, int32_t out_channels, int32_t nframes);

/* [audio or main] Move up to `cap` of the plugin's own parameter changes
 * into `out`; returns how many. Never waits: what it cannot take now waits
 * for the next call. */
size_t ojhost_take_gestures(OjPlugin* plugin, OjGesture* out, size_t cap);

uint32_t ojhost_latency_samples(const OjPlugin* plugin);
/* The tail in samples at the prepared rate; UINT32_MAX for an endless one. */
uint32_t ojhost_tail_samples(const OjPlugin* plugin);
uint32_t ojhost_param_count(const OjPlugin* plugin);

/* [main] The plugin's text for a normalised value of a parameter, into `buf`
 * (`cap` bytes, NUL-terminated). Returns 1 when it gave one. */
int32_t ojhost_param_text(OjPlugin* plugin, uint32_t index, float value, char* buf, size_t cap);

/* [main, also while a block runs] The plugin's whole state: a buffer of `*out_len` bytes to free with
 * `ojhost_free_state`, or NULL when it has none. */
uint8_t* ojhost_get_state(OjPlugin* plugin, size_t* out_len);
void ojhost_free_state(uint8_t* data, size_t len);
/* [main] 1 once when the plugin said that its program, or something of its
 * state that no parameter tells, changed. What follows a state or a start it
 * was given does not count. */
int32_t ojhost_take_state_changed(OjPlugin* plugin);
/* [main] Give the plugin a state `ojhost_get_state` made. */
void ojhost_set_state(OjPlugin* plugin, const uint8_t* data, size_t len);

/* Where a window is, and the size of what is in it, in JUCE's own points. */
typedef struct OjPlace {
    int32_t x, y, width, height;
} OjPlace;

/* [main] Open the plugin's own editor, for this very instance, in a window of
 * its own titled `title`, and show it at `at`, or where the desktop puts it
 * when that is NULL or off every screen; an editor that is open is brought
 * forward. Returns 1, or 0 with `err`. */
int32_t ojhost_editor_open(OjPlugin* plugin, const char* title, const OjPlace* at, const char** err);
/* [main] Where the editor's window is. Returns 0 when it is not to be seen. */
int32_t ojhost_editor_place(OjPlugin* plugin, OjPlace* out);
/* [main] Close the editor, if it is open. */
void ojhost_editor_close(OjPlugin* plugin);
/* [main] 1 once when the person closed the editor's window; the window is
 * gone when this returns. */
int32_t ojhost_editor_was_closed(OjPlugin* plugin);

/* The same window for an editor that another host makes: a CLAP's, which
 * draws in a window it is given. Sizes are in the pixels such an editor
 * counts in (points on macOS). All of it is [main]. */
typedef struct OjWindow OjWindow;
/* Make one, not shown yet. NULL with `err` when there is no display. */
OjWindow* ojhost_window_make(const char* title, const char** err);
/* The native window an editor draws in (an X11 window, an HWND, an NSView);
 * there once `ojhost_window_fit` was called. */
void* ojhost_window_parent(OjWindow* window);
/* Pixels to a point, which the editor is told to draw at. */
double ojhost_window_scale(OjWindow* window);
/* Give it the editor's size. Whether a person may change that is settled by
 * the first call. */
void ojhost_window_fit(OjWindow* window, uint32_t width, uint32_t height, int32_t resizable);
/* Show it and bring it forward; `at` as for `ojhost_editor_open`. */
void ojhost_window_show(OjWindow* window, const OjPlace* at);
void ojhost_window_size(OjWindow* window, uint32_t* width, uint32_t* height);
/* As `ojhost_editor_place`. */
int32_t ojhost_window_place(OjWindow* window, OjPlace* out);
/* 1 once the person closed it; it is hidden, and still there. */
int32_t ojhost_window_closed(OjWindow* window);
void ojhost_window_free(OjWindow* window);

/* [main] Run what JUCE has waiting: window events, timers, the plugins' own
 * main-thread work. Returns at once when there is nothing (on macOS within
 * about two milliseconds); returns 0 when JUCE was never started in this
 * process (nothing to run), else 1. */
int32_t ojhost_idle(void);

/* [main] Unload. */
void ojhost_unload(OjPlugin* plugin);

#if defined(OJHOST_FAULT_INJECT)
/* DEV/TEST ONLY (env OJHOST_FAULT_INJECT=1 at build time): the next guarded
 * block faults once, to prove the boundary on a live machine. */
void ojhost_arm_fault(void);
#endif

#ifdef __cplusplus
} /* extern "C" */
#endif

#endif /* OJHOST_JUCE_H */
