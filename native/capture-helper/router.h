// Audio routing: connects apps and microphones to output devices.
//
// Windows plays each app on one device, its main cable. This program sets that
// device and the app's volume, records the app, and plays the copy on every
// other connected device. Microphones are always played by this program.
//
// Commands arrive on stdin, one per line, with tabs between the parts:
//   input ID app PROGRAM            an app, by its program file
//   input ID mic DEVICE             a microphone, by its device id
//   cable INPUT DEVICE VOLUME MUTED connects an input to an output device
//   apply                           replaces all inputs and cables with the
//                                   ones since the last apply
//   volume DEVICE VOLUME            sets the volume of an output device
//   mute DEVICE 0|1
//   levels 0|1                      starts or stops the "levels" events
// Volumes run from 0 to 1.
//
// Events leave on stdout, one JSON object per line:
//   devices  outputs and microphones, with the volume of each output
//   apps     apps that are open or play sound
//   state    what became of each input and output
//   volume   the user changed an app's volume in Windows
//   levels   loudest samples, about 15 times a second
//   pending  apps that could not be put back yet, because they are closed
//
// The journal keeps the original settings of each app that was changed. They
// are put back when the app leaves the routing, when stdin closes, and after a
// crash the next time that this program starts.
#pragma once

#include <string>

// `ignored` is the program whose own sound is never routed.
int route(const std::wstring& journal, const std::wstring& ignored);
