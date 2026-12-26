import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gameMicName, isVirtual, micOutput, MIC_OUTPUT_OFF } from '../src/renderer/pclink/micOutput.ts';

const speakers = { id: 's', label: 'Speakers (Realtek(R) Audio)' };
const cable = { id: 'c', label: 'CABLE Input (VB-Audio Virtual Cable)' };
const cableA = { id: 'a', label: 'CABLE-A Input (VB-Audio Virtual Cable A)' };
const cableMic = { id: 'm', label: 'CABLE Output (VB-Audio Virtual Cable)' };

test('the microphone plays into VB-CABLE until another device is chosen', () => {
  const outputs = [speakers, cable];
  assert.equal(micOutput({ outputs, micOutputId: '' }), cable);
  assert.equal(micOutput({ outputs, micOutputId: 's' }), speakers);
  assert.equal(micOutput({ outputs, micOutputId: MIC_OUTPUT_OFF }), null);
});

test('without VB-CABLE or with a missing device, nothing plays on the speakers', () => {
  assert.equal(micOutput({ outputs: [speakers], micOutputId: '' }), null);
  assert.equal(micOutput({ outputs: [speakers], micOutputId: 'gone' }), null);
});

test('names the microphone that games should use', () => {
  assert.equal(gameMicName(cable, [cableMic]), cableMic.label);
  assert.equal(gameMicName({ id: 'default', label: `Default - ${cable.label}` }, [cableMic]), cableMic.label);
  assert.equal(gameMicName(cableA, [cableMic]), 'CABLE-A Output');
  assert.equal(gameMicName(speakers, [cableMic]), '');
  assert.equal(gameMicName({ id: 'l', label: 'Line Input (USB Audio)' }, []), '');
  assert.equal(gameMicName(null, [cableMic]), '');
  assert.ok(isVirtual('Voicemeeter AUX Input (VB-Audio Voicemeeter AUX VAIO)') && !isVirtual(speakers.label));
});
