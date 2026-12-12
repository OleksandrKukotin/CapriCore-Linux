// SPDX-License-Identifier: GPL-3.0-only
import { INTERFACE_LOCALES } from '../../shared/interface-translations.mjs';

const labels = {
  menuTitle: 'Guides and FAQ',
  title: 'FAQ',
  description: 'Answers about setup, models, voice, privacy and more.',
  searchLabel: 'Search FAQ',
  empty: 'No matching questions.',
  back: 'Back to help',
  close: 'Close help',
  unavailable: 'Could not open this destination.',
};

const settings = (section, label) => ({ section, label });
const external = (link, label) => ({ link, label });
const models = settings('models', 'Language model');
const api = settings('api', 'API connections');
const updates = settings('updates', 'Updates');
const microphone = settings('microphone', 'Voice input');
const replies = settings('voice', 'Spoken replies');
const report = settings('bug', 'Report a bug');
const releases = external('releases', 'Official releases');
const github = external('github', 'Source code on GitHub');

// Adapted from the upstream Discord community FAQ and rewritten for the Linux
// fork. Keep routes and link identifiers separate from translated prose.
const topics = [
  [
    'Download and access',
    [
      [
        'download',
        'Where can I get Capri?',
        'CapriCore-Linux runs from source. Clone the repository from GitHub or download the source archive of the latest release.',
        github,
        releases,
      ],
      [
        'free',
        'Is Capri free?',
        'The public version of Capri is free and open source. Supporting the project is optional. Cloud providers may charge for their services.',
        github,
      ],
      [
        'install',
        'How do I install Capri?',
        'Install Node.js 24 with npm, then run npm ci, npm run setup, npm run models:pull and npm run desktop in the Capri folder. Local models and memory recall also need llama-server from llama.cpp.',
        github,
      ],
      [
        'no-installer',
        'Is there an installer or a package?',
        'Not yet. Capri runs from a git checkout or a source archive. A desktop entry and distribution packages are on the roadmap.',
        github,
      ],
    ],
  ],
  [
    'Models and performance',
    [
      [
        'key',
        'Do I need an API key?',
        'Local models run on your computer without an API key. A key is needed only if your chosen API provider requires one.',
        models,
        api,
      ],
      [
        'local-api',
        'What is the difference between a local model and an API?',
        'A local model uses your CPU, GPU and memory. A cloud API sends requests to the selected provider, needs an internet connection and may cost money.',
        models,
        api,
      ],
      [
        'which-model',
        'Which model should I choose?',
        'Start with the model npm run setup recommends for your hardware. Smaller models generally respond faster and use less memory. Check model support for images and tools if you need those features.',
        models,
      ],
      [
        'own-model',
        'Can I use my own model or API?',
        'Capri supports compatible local GGUF models and API connections. Enter the provider URL, the exact model ID and the key if required. Image and tool support depends on the model and provider.',
        models,
        api,
      ],
      [
        'no-download',
        'Can Capri chat without downloading a model?',
        'Yes. Add an API connection, or run npm run claude-bridge to chat through a signed-in Claude Code. Memory recall still needs llama-server and the memory model.',
        api,
      ],
      [
        'slow',
        'Why is Capri slow or using so much RAM or VRAM?',
        'Try a smaller local model or a shorter context window. You can also close other demanding apps or use a cloud API. CPU-only generation can take longer.',
        models,
        api,
      ],
      [
        'gaming',
        'Can I use Capri while gaming?',
        'Yes. Local generation and speech may compete with the game for CPU, GPU and memory. If performance drops, try a smaller model or a cloud API for chat.',
        models,
        api,
      ],
      [
        'requirements',
        'What are the minimum requirements?',
        'The smallest supported setup is 64-bit Linux on x86-64 with a Wayland or X11 desktop and 8 GiB of system RAM. Larger models and speech components need more.',
      ],
      [
        'amd-intel',
        'Does Capri work with AMD or Intel graphics?',
        'It depends on the graphics device, driver and model. Check the model device options in the app. Some voice and model configurations run on the CPU.',
        models,
      ],
      [
        'memory-off',
        'Why is memory recall turned off?',
        'Memory recall needs llama-server and the memory model. When they are missing but chat can still run, Capri turns recall off instead of staying offline. Run npm run models:pull -- --embedding-only, then restart Capri.',
        models,
      ],
    ],
  ],
  [
    'Updates and installation issues',
    [
      [
        'update',
        'How do I update Capri?',
        'In a git checkout, run git pull and npm ci, then restart Capri. With a source archive, extract the newer archive, move the data and .runtime folders into it and run npm ci. Updates shows when a newer release is available.',
        updates,
        releases,
      ],
      [
        'data-update',
        'Will updating delete my conversations and models?',
        'Updating preserves settings, conversations and downloaded models: they live in the data and .runtime folders, which git ignores. Back them up before trying an experimental build.',
        updates,
      ],
      [
        'setup-time',
        'Why is setup taking so long?',
        'npm run models:pull and speech setup download large model files and dependencies. Check the progress, your connection and free disk space.',
      ],
      [
        'setup-failed',
        'What if setup or voice dependencies fail?',
        'Run npm run doctor to check the requirements, read the exact error, check free disk space and your connection, then retry. If it keeps failing, report a bug with that error.',
        report,
      ],
    ],
  ],
  [
    'Voice',
    [
      [
        'talk',
        'How do I talk to Capri?',
        'Enable Voice input, select a microphone and make sure your desktop allows Capri to use it. Use the microphone beside the message field to speak now, or enable the wake phrase in the toolbar.',
        microphone,
      ],
      [
        'silent',
        'Why is Capri not speaking?',
        'Enable Spoken replies, check that the speaker is unmuted, and select a compatible installed voice or configure a voice API. Microphone input and spoken replies have separate controls.',
        replies,
      ],
      [
        'linux-voices',
        'Which voices work on Linux?',
        'eSpeak NG and Kokoro 82M run on the CPU without Python. Both need espeak-ng from your distribution. The other voices need speech components that are still being ported.',
        replies,
      ],
      [
        'text-only',
        'Can I use Capri without a microphone or spoken replies?',
        'Yes. Type in the message field and press Enter. The message field and conversation history work with voice input and spoken replies turned off.',
        microphone,
        replies,
      ],
    ],
  ],
  [
    'Safety and supported platforms',
    [
      [
        'desktops',
        'Which desktops does Capri support?',
        'Capri is developed on Arch Linux with sway and labwc and tested on KDE Plasma 6. GNOME has no layer-shell, so the avatar stays in her window there.',
      ],
      [
        'platforms',
        'Is there a Windows, macOS or mobile version?',
        'This fork is Linux only. The Windows version is the upstream CapriCore project. A macOS or mobile release is not planned.',
      ],
      [
        'roaming',
        'Why can’t Capri roam on my desktop?',
        'Roaming and teleports need the layer-shell overlay. Run npm run overlay:build once; it needs Rust. GNOME has no layer-shell, so roaming stays off there.',
      ],
      [
        'computer-access',
        'Do I need to give Capri full computer access?',
        'Full computer access is optional. It lets Capri open apps and use extra folders without asking each time. You can revoke it in Settings.',
        settings('computer', 'Computer control'),
      ],
      [
        'anti-cheat',
        'Can I use Capri with games that use anti-cheat?',
        'Compatibility depends on the game and its anti-cheat system. Check the game rules before enabling computer control or overlays during play.',
        settings('computer', 'Computer control'),
      ],
    ],
  ],
  [
    'Languages',
    [
      [
        'languages',
        'Can I use Capri in other languages?',
        'Choose the interface and conversation languages separately. Speech recognition and spoken voice options depend on the language and the installed speech components.',
        settings('languages', 'Languages'),
        microphone,
        replies,
      ],
    ],
  ],
  [
    'Uninstallation, reports and support',
    [
      [
        'uninstall',
        'How do I uninstall Capri?',
        'Run npm stop, then delete the Capri folder. Models, conversations and settings are inside it. API keys saved in your keyring stay there until you remove them.',
      ],
      [
        'bug',
        'Where can I report a bug?',
        'Open Report a bug from the toolbar or Settings. Include your Capri version, steps to reproduce and the exact error. Review diagnostic attachments before sharing them. You can also check existing GitHub issues.',
        report,
        external('issue-list', 'GitHub issues'),
      ],
    ],
  ],
];

export const FAQ_KEYS = [
  ...new Set([
    ...Object.values(labels),
    ...topics.flatMap(([title, items]) => [
      title,
      ...items.flatMap(([, question, answer, ...actions]) => [
        question,
        answer,
        ...actions.map(({ label }) => label),
      ]),
    ]),
  ]),
];

export function faqContent(ui) {
  return {
    ...Object.fromEntries(Object.entries(labels).map(([key, label]) => [key, ui.text(label)])),
    lang: ui.language,
    direction: INTERFACE_LOCALES.find(({ id }) => id === ui.language)?.direction ?? 'ltr',
    groups: topics.map(([title, items]) => ({
      title: ui.text(title),
      items: items.map(([id, question, answer, ...actions]) => ({
        id,
        question: ui.text(question),
        answer: ui.text(answer),
        actions: actions.map((action) => ({ ...action, label: ui.text(action.label) })),
      })),
    })),
  };
}
