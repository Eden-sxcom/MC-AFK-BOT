// Render Web Service entry point for MC AFK Bot.
// Original bot logic and commands are retained; this adds an HTTP health server.

import 'dotenv/config';
import { createServer } from 'node:http';
import { Client, GatewayIntentBits, Partials } from 'discord.js';
import {
  msg,
  ContainerBuilder,
  MessageFlags,
  thinDivider,
  text,
} from './ui.js';
import { BotManager } from './BotManager.js';

// ─── Configuration ────────────────────────────────────────────────────────────

const DISCORD_TOKEN = process.env.DISCORD_TOKEN?.trim();
const GUILD_ID = process.env.GUILD_ID?.trim() || null;
const PORT = Number.parseInt(process.env.PORT || '10000', 10);

if (!DISCORD_TOKEN) {
  console.error('[ERROR] DISCORD_TOKEN is not set. Add it in Render → Environment.');
  process.exit(1);
}

if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  console.error(`[ERROR] Invalid PORT value: ${process.env.PORT}`);
  process.exit(1);
}

// ─── HTTP server (required by Render Web Services) ─────────────────────────────
// Render routes web traffic to PORT, so bind to 0.0.0.0 (not localhost).

const httpServer = createServer((req, res) => {
  const method = req.method || 'GET';
  const pathname = (req.url || '/').split('?')[0];

  const respond = (statusCode, contentType, body) => {
    res.writeHead(statusCode, {
      'Content-Type': contentType,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(method === 'HEAD' ? undefined : body);
  };

  if (method !== 'GET' && method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return respond(405, 'text/plain; charset=utf-8', 'Method Not Allowed');
  }

  if (pathname === '/' || pathname === '/health' || pathname === '/healthz') {
    const payload = {
      status: 'ok',
      service: 'MC AFK Bot',
      discordReady: client.isReady(),
      activeMinecraftBots: botManager.bots.size,
    };
    return respond(200, 'application/json; charset=utf-8', JSON.stringify(payload));
  }

  return respond(404, 'text/plain; charset=utf-8', 'Not Found');
});

httpServer.on('error', (error) => {
  console.error('[HTTP] Server error:', error);
  shutdown('HTTP_SERVER_ERROR', 1);
});

httpServer.listen(PORT, '0.0.0.0', () => {
  console.log(`[HTTP] Health server listening on 0.0.0.0:${PORT}`);
});

// ─── Discord client ───────────────────────────────────────────────────────────

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
  partials: [Partials.Channel],
});

const botManager = new BotManager();

client.on('error', (error) => {
  console.error('[Discord] Client error:', error);
});

client.once('clientReady', () => {
  if (GUILD_ID) {
    console.log(`[Discord] Logged in as ${client.user.tag}; restricted to guild ${GUILD_ID}`);
  } else {
    console.log(`[Discord] Logged in as ${client.user.tag}; active in all servers`);
  }
});

// ─── Help ──────────────────────────────────────────────────────────────────────

const COMMANDS = [
  { usage: '!join <ip[:port]> [username]', desc: 'Join a cracked server.' },
  { usage: '!premjoin <ip[:port]>', desc: 'Join an online-mode server via Microsoft account.' },
  { usage: '!leave <ip> <username>', desc: 'Disconnect a bot.' },
  { usage: '!say <ip> <username> <message>', desc: 'Send a chat message in-game.' },
  { usage: '!bots', desc: 'List all active bots.' },
  { usage: '!jump <ip> <username>', desc: 'Force a bot to jump.' },
  { usage: '!help', desc: 'Show this reference.' },
];

function buildHelp() {
  const container = new ContainerBuilder();

  container.addTextDisplayComponents(text('## MC AFK Bot Commands'));
  container.addSeparatorComponents(thinDivider());

  const commandLines = COMMANDS
    .map((command) => `\`${command.usage}\` **- ${command.desc}**`)
    .join('\n');

  container.addTextDisplayComponents(
    text(
      '**Send Minecraft AFK bots to any server and control them from Discord.**\n' +
      '\n**Main Commands:**\n' + commandLines,
    ),
  );

  container.addSeparatorComponents(thinDivider());
  container.addTextDisplayComponents(text('**Made by:** Ayliee · AeroX Development'));
  container.addSeparatorComponents(thinDivider());
  container.addTextDisplayComponents(
    text('-# Bots auto-jump every 5s and rotate view every 30s to prevent AFK kicks.'),
  );

  return { components: [container], flags: MessageFlags.IsComponentsV2 };
}

// ─── Per-user command rate limiting ────────────────────────────────────────────

const COOLDOWN_MS = 3_000;
const cooldowns = new Map();

function isRateLimited(userId) {
  const lastCommandAt = cooldowns.get(userId);
  const now = Date.now();
  if (lastCommandAt && now - lastCommandAt < COOLDOWN_MS) return true;
  cooldowns.set(userId, now);
  return false;
}

// ─── Minecraft username validation ─────────────────────────────────────────────

const MC_USERNAME_RE = /^[a-zA-Z0-9_]{3,16}$/;

function isValidUsername(username) {
  return MC_USERNAME_RE.test(username);
}

// ─── Discord commands ──────────────────────────────────────────────────────────

client.on('messageCreate', async (message) => {
  if (message.author.bot) return;
  if (!message.guild || !message.content) return;
  if (GUILD_ID && message.guild.id !== GUILD_ID) return;

  const args = message.content.trim().split(/\s+/);
  const command = args[0].toLowerCase();
  const knownCommands = ['!help', '!join', '!premjoin', '!leave', '!say', '!bots', '!jump'];
  if (!knownCommands.includes(command)) return;

  if (isRateLimited(message.author.id)) {
    return message.reply(msg('-# Please wait a moment before sending another command.'));
  }

  if (command === '!help') {
    return message.reply(buildHelp());
  }

  if (command === '!join') {
    if (!args[1]) return message.reply(msg('usage: `!join <ip[:port]> [username]`'));
    const [host, rawPort] = args[1].split(':');
    const port = Number.parseInt(rawPort, 10) || 25565;
    const username = args[2] || `AFK_${Math.floor(Math.random() * 9999)}`;

    if (!host || !isValidUsername(username)) {
      return message.reply(
        msg('Invalid host or username. Username must be 3–16 letters, numbers, or underscores.'),
      );
    }

    botManager.joinCracked({ host, port, username }, message.channel);
    return;
  }

  if (command === '!premjoin') {
    if (!args[1]) return message.reply(msg('usage: `!premjoin <ip[:port]>`'));
    const [host, rawPort] = args[1].split(':');
    const port = Number.parseInt(rawPort, 10) || 25565;
    if (!host) return message.reply(msg('Please provide a valid server address.'));
    botManager.joinPremium(message.author.id, { host, port }, message.channel);
    return;
  }

  if (command === '!leave') {
    if (!args[1] || !args[2]) return message.reply(msg('usage: `!leave <ip> <username>`'));
    const [host] = args[1].split(':');
    botManager.removeBot(args[2], host, message.channel);
    return;
  }

  if (command === '!say') {
    if (!args[1] || !args[2] || !args[3]) {
      return message.reply(msg('usage: `!say <ip> <username> <message>`'));
    }
    const [host] = args[1].split(':');
    const username = args[2];
    const chatText = args.slice(3).join(' ');
    botManager.say(username, host, chatText, message.channel);
    return;
  }

  if (command === '!bots') {
    return message.reply(botManager.getStatus());
  }

  if (command === '!jump') {
    if (!args[1] || !args[2]) return message.reply(msg('usage: `!jump <ip> <username>`'));
    const [host] = args[1].split(':');
    botManager.jump(args[2], host, message.channel);
  }
});

// ─── Graceful shutdown ────────────────────────────────────────────────────────

let isShuttingDown = false;

function shutdown(signal, exitCode = 0) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`[Shutdown] ${signal}; closing Minecraft and Discord connections...`);

  for (const minecraftBot of botManager.bots.values()) {
    try {
      minecraftBot.stop();
    } catch (error) {
      console.error('[Shutdown] Could not stop a Minecraft bot:', error);
    }
  }
  botManager.bots.clear();

  try {
    client.destroy();
  } catch (error) {
    console.error('[Shutdown] Could not close Discord client:', error);
  }

  const finish = () => {
    process.exitCode = exitCode;
  };

  if (httpServer.listening) {
    httpServer.close(finish);
  } else {
    finish();
  }

  const forceExitTimer = setTimeout(() => process.exit(exitCode || 1), 10_000);
  forceExitTimer.unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// Start Discord after the HTTP port is open so Render can detect the web server
// even while the Discord Gateway connection is being established.
client.login(DISCORD_TOKEN).catch((error) => {
  console.error('[Discord] Login failed:', error?.message || error);
  shutdown('DISCORD_LOGIN_FAILED', 1);
});
