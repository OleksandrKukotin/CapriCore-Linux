// SPDX-License-Identifier: GPL-3.0-only
import path from 'node:path';
import localeIndex from '../../../shared/interface-locales.json' with { type: 'json' };
import { loadStartupIntro } from './startup-intro-assets.mjs';
import { hangingCelAssetNames } from '../../renderer/avatar/hanging-cels.mjs';
const rendererFiles = [
  'index.html',
  'minimized-chip.html',
  'windows/minimized-chip/minimized-chip.css',
  'windows/minimized-chip/minimized-chip.mjs',
  'settings.html',
  'windows/settings/settings.css',
  'settings/model-device-panel.mjs',
  'settings/developer-panel.mjs',
  'windows/settings/developer-panel.css',
  'windows/settings/credits.css',
  'settings/credits-panel.mjs',
  'settings/credits-rays.mjs',
  'windows/settings/settings-app.mjs',
  'settings/audio-routing-panel.mjs',
  'windows/settings/settings-divider.mjs',
  'windows/settings/settings-loading.mjs',
  'windows/settings/settings-api.mjs',
  'settings/settings-registry.mjs',
  'windows/settings/settings-guide.mjs',
  'windows/settings/settings-guide-core.mjs',
  'windows/settings/settings-guide-skills.mjs',
  'windows/settings/settings-guide-advanced.mjs',
  'windows/main/skill-toolbar.mjs',
  'windows/settings/settings-search.mjs',
  'windows/settings/settings-location.mjs',
  'settings-help.html',
  'windows/settings-help/settings-help.css',
  'windows/settings-help/settings-help.mjs',
  'windows/main/stopwatch-hud.mjs',
  'windows/main/memory-hud.mjs',
  'shared/resource-metrics.mjs',
  'effects/motion-settings.mjs',
  'windows/main/app.js',
  'windows/main/attachment-composer.mjs',
  'shared/clipboard-files.mjs',
  'windows/main/history-attachments.mjs',
  'attachment-viewer.html',
  'windows/attachment-viewer/attachment-viewer.mjs',
  'windows/attachment-viewer/attachment-viewer.css',
  'shared/styles.css',
  'shared/cyberpunk.css',
  'shared/guide.css',
  'windows/main/guide-content.mjs',
  'windows/main/guide-overlay.mjs',
  'windows/main/faq-content.mjs',
  'avatar/presence-model.mjs',
  'windows/main/thinking-mode.mjs',
  'windows/main/internet-mode.mjs',
  'shared/thinking-mode.css',
  'effects/signal-fx.mjs',
  'effects/glitch-settings.mjs',
  'shared/interface-theme.mjs',
  'effects/panel-frames.mjs',
  'effects/crt-screen.mjs',
  'shared/screen-geometry.mjs',
  'avatar/animation-director.mjs',
  'avatar/avatar-mouth.mjs',
  'avatar/avatar-drag-tether.mjs',
  'avatar-detach.html',
  'windows/avatar-detach/avatar-detach.css',
  'windows/avatar-detach/avatar-detach.mjs',
  'avatar/avatar-surface-performance.mjs',
  'avatar/hanging-cels.mjs',
  'avatar/idle-gesture-rig.mjs',
  'avatar/screen-interaction-motion.mjs',
  'avatar/surface-gaze.mjs',
  'windows/avatar-detach/detached-reply-layout.mjs',
  'windows/avatar-detach/reply-bubble-outline.mjs',
  'windows/avatar-detach/reply-pages.mjs',
  'avatar-composer.html',
  'windows/avatar-composer/avatar-composer.css',
  'windows/avatar-composer/avatar-composer.mjs',
  'avatar/avatar-headpat.mjs',
  'avatar/avatar-tap-effect.mjs',
  'avatar/avatar-headpat.css',
  'avatar/avatar-sleep.css',
  'avatar/avatar-observation.css',
  'avatar/avatar-observation.mjs',
  'avatar/avatar-wave.mjs',
  'avatar/avatar-teleport-motion.mjs',
  'effects/sandevistan-motion.mjs',
  'effects/teleport-effects.mjs',
  'effects/spark-atlas.mjs',
  'avatar/avatar-teleport-sound.mjs',
  'effects/dimming-settings.mjs',
  'effects/dimming-mask.mjs',
  'windows/main/overflow-ticker.mjs',
  'voice/subtitles.mjs',
  'voice/subtitle-controller.mjs',
  'voice/speech-text.mjs',
  'voice/voice-player.mjs',
  'voice/local-audio-output.mjs',
  'voice/voice-volume.mjs',
  'voice/voice-volume-menu.mjs',
  'windows/main/reply-visibility.mjs',
  'voice/call-audio-settings.mjs',
  'voice/call-audio-route.mjs',
  'windows/main/call-camera-frame.mjs',
  'voice/call-microphone.mjs',
  'voice/voice-effects.mjs',
  'voice/voice-effects-settings.mjs',
  'settings/voice-effects-panel.mjs',
  'settings/speech-panel.mjs',
  'voice/speech-settings.mjs',
  'shared/interface-translations.mjs',
  'shared/language-settings.mjs',
  'settings/language-panel.mjs',
  'settings/companion-panel.mjs',
  'settings/saved-memory-panel.mjs',
  'settings/knowledge-panel.mjs',
  'settings/private-memory-panel.mjs',
  'settings/user-tools-panel.mjs',
  'settings/updates-panel.mjs',
  'windows/main/update-notification.mjs',
  'windows/main/update-notification.css',
  'settings/models-panel.mjs',
  'settings/huggingface-panel.mjs',
  'settings/voice-model-panel.mjs',
  'settings/external-tts-panel.mjs',
  'voice/external-tts-settings.mjs',
  'settings/inference-panel.mjs',
  'settings/desktop-ai-panel.mjs',
  'windows/main/inference-picker.mjs',
  'windows/main/local-load-controls.mjs',
  'settings/inference-endpoint.mjs',
  'settings/api-key.mjs',
  'settings/inference-privacy.mjs',
  'shared/confirmation-dialog.mjs',
  'shared/confirmation-requests.mjs',
  'shared/button-feedback.mjs',
  'windows/main/startup-panel.mjs',
  'windows/main/startup-intro.mjs',
  'windows/main/startup-intro-motion.mjs',
  'voice/microphone-button.mjs',
  'settings/file-access-panel.mjs',
  'settings/applications-panel.mjs',
  'settings/initiative-panel.mjs',
  'settings/screen-panel.mjs',
  'shared/screen-mosaic.mjs',
  'settings/time-panel.mjs',
  'settings/screen-watch.mjs',
  'settings/screen-change.mjs',
  'voice/microphone.mjs',
  'voice/wake-feedback.mjs',
  'voice/microphone-worklet.mjs',
];
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
};
/** An explicit resource table; never expose a directory or user-supplied path. */
export function createDesktopResources({
  root,
  directory,
  catalog,
  spriteFile,
  startupIntro = loadStartupIntro(root),
}) {
  const resources = new Map(
    rendererFiles.map((name) => [
      '/' + name,
      { file: path.join(directory, 'renderer', name), type: types[path.extname(name)] },
    ]),
  );
  for (const module of [
    'settings-catalog.mjs',
    'attachment-formats.mjs',
    'web-search/settings.mjs',
  ]) {
    const name = 'packages/skills/src/' + module;
    resources.set('/' + name, { file: path.join(root, name), type: types['.mjs'] });
  }
  resources.set('/packages/runtime/src/hardware/imported-model.mjs', {
    file: path.join(root, 'packages/runtime/src/hardware/imported-model.mjs'),
    type: types['.mjs'],
  });
  for (const name of [
    'main/screen/clip-command.mjs',
    'main/app/credits-epithets.mjs',
    'main/voice/wake-phrase.mjs',
    'main/avatar/avatar-layout.mjs',
    'main/avatar/avatar-body-regions.mjs',
    'main/avatar/avatar-grip-rig.mjs',
    'main/avatar/avatar-pose-motion.mjs',
    'main/avatar/avatar-motion-protocol.mjs',
    'main/call/call-camera-protocol.mjs',
    'main/app/sleep-service.mjs',
  ])
    resources.set('/' + name, { file: path.join(directory, name), type: types['.mjs'] });
  for (const name of ['languages.json', 'interface-locales.json'])
    resources.set('/shared/' + name, {
      file: path.join(root, 'apps/shared', name),
      type: 'application/json; charset=utf-8',
    });
  for (const id of Object.keys(localeIndex.locales)) {
    resources.set('/locales/' + id + '.json', {
      file: path.join(directory, 'locales', id + '.json'),
      type: 'application/json; charset=utf-8',
    });
    resources.set('/locales/guide-' + id + '.json', {
      file: path.join(directory, 'guide-locales', id + '.json'),
      type: 'application/json; charset=utf-8',
    });
  }
  resources.set('/hall-of-fame.json', {
    file: path.join(root, 'config/content/hall-of-fame.json'),
    type: 'application/json; charset=utf-8',
  });
  for (const name of ['pdf.mjs', 'pdf.worker.mjs'])
    resources.set('/attachment-' + name, {
      file: path.join(root, 'node_modules/pdfjs-dist/build', name),
      type: types['.mjs'],
    });
  resources.set('/fonts/exo2.ttf', {
    file: path.join(root, 'assets/fonts/exo2/Exo2-Variable.ttf'),
    type: 'font/ttf',
  });
  resources.set('/sprite.png', { file: spriteFile, type: 'image/png' });
  resources.set('/headpat-face.png', {
    file: path.join(root, 'assets/default/capri-headpat.png'),
    type: 'image/png',
  });
  resources.set('/capri-wave.webp', {
    file: path.join(root, 'assets/default/capri-wave.webp'),
    type: 'image/webp',
    asyncRead: true,
  });
  for (const name of hangingCelAssetNames)
    resources.set('/hanging-cels/' + name + '.webp', {
      file: path.join(root, 'assets/default/hanging-cels', name + '.webp'),
      type: 'image/webp',
      asyncRead: true,
    });
  for (const brand of ['github', 'capricore'])
    resources.set(`/brand/${brand}.svg`, {
      file: path.join(root, 'assets/default/brand', `${brand}.svg`),
      type: 'image/svg+xml',
    });
  for (const frame of catalog.portraitFrames)
    resources.set(`/sprites/${frame.id}.png`, { file: frame.file, type: 'image/png' });
  for (const frame of catalog.desktopPoseFrames ?? [])
    resources.set(new URL(frame.url).pathname, { file: frame.file, type: 'image/png' });
  for (const note of catalog.musicNotes ?? [])
    resources.set(new URL(note.url).pathname, { file: note.file, type: 'image/png' });
  for (const frame of startupIntro?.frames ?? [])
    resources.set(new URL(frame.url).pathname, { file: frame.file, type: 'image/png' });
  return resources;
}
