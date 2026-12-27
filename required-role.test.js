// Tests for the required-role check (/automod required-role), using fake interactions.
// Run with: npm.cmd test

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PermissionFlagsBits as P, PermissionsBitField } from 'discord.js';

// Must be set before storage.js loads, so the real data.json is never touched.
const dir = mkdtempSync(join(tmpdir(), 'allegations-'));
process.env.ALLEGATIONS_DATA_FILE = join(dir, 'data.json');
const { commands } = await import('./commands.js');
const { automodSettings } = await import('./storage.js');
after(() => rmSync(dir, { recursive: true, force: true }));

const GUILD = '100000000000000000';
const LEVEL_20 = '200000000000000000';
const OTHER = '300000000000000000';
const command = (name) => commands.find((c) => c.data.name === name);

/** Runs a command as a member with these permissions and roles; returns the first reply's text. */
async function run(name, { permissions = 0n, roles = [], sub = null, role = null, serverRoles = [LEVEL_20, OTHER] } = {}) {
  const replies = [];
  await command(name).execute({
    guildId: GUILD,
    guild: { roles: { cache: new Map(serverRoles.map((id) => [id, {}])) } },
    user: { id: '400000000000000000' },
    member: { roles: { cache: new Map(roles.map((id) => [id, {}])) } },
    memberPermissions: new PermissionsBitField(permissions),
    createdTimestamp: 0,
    inCachedGuild: () => true,
    options: {
      getSubcommand: () => sub,
      getRole: () => role && { id: role, toString: () => `<@&${role}>` },
      getString: () => '   ', // blank, so /new stops right after the role check
    },
    reply: async (r) => replies.push(r.content),
    fetchReply: async () => ({ createdTimestamp: 5 }),
    editReply: async () => {},
  });
  return replies[0];
}
const setRole = (role, permissions = P.Administrator) => run('automod', { sub: 'required-role', role, permissions });

beforeEach(() => {
  automodSettings(GUILD).requiredRoleId = null;
});

test('without a required role everyone can use the bot', async () => {
  assert.match(await run('ping'), /Pinging/);
  assert.match(await run('new'), /can't be empty/);
});

test('with a required role, only members who have it (and admins) can use the bot', async () => {
  assert.match(await setRole(LEVEL_20), /now need/);
  assert.equal(JSON.parse(readFileSync(process.env.ALLEGATIONS_DATA_FILE, 'utf8')).guilds[GUILD].automod.requiredRoleId, LEVEL_20);
  for (const name of ['new', 'ping']) {
    assert.match(await run(name), /You need the/);
    assert.match(await run(name, { roles: [OTHER] }), /You need the/);
    assert.doesNotMatch(await run(name, { roles: [LEVEL_20] }), /You need the/);
    assert.doesNotMatch(await run(name, { permissions: P.Administrator }), /You need the/);
  }
});

test('only admins can set or remove the required role', async () => {
  await setRole(LEVEL_20);
  assert.match(await setRole(OTHER, P.ManageMessages), /Only members with/);
  assert.match(await setRole(null, P.ManageMessages), /Only members with/);
  assert.equal(automodSettings(GUILD).requiredRoleId, LEVEL_20);
  assert.match(await setRole(null), /everyone/);
  assert.equal(automodSettings(GUILD).requiredRoleId, null);
});

test('@everyone is refused', async () => {
  assert.match(await setRole(GUILD), /Everyone has that role/);
  assert.equal(automodSettings(GUILD).requiredRoleId, null);
});

test('if the role is deleted the bot stays locked', async () => {
  await setRole(LEVEL_20);
  assert.match(await run('new', { serverRoles: [OTHER] }), /was deleted/);
});
