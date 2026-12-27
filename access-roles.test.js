// Tests for who may use the bot (/automod role-add and role-remove), using fake interactions.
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
const { automodSettings, guildData, LIMITS } = await import('./storage.js');
after(() => rmSync(dir, { recursive: true, force: true }));

const GUILD = '100000000000000000';
const LEVEL_15 = '200000000000000000';
const ADULT = '300000000000000000';
const MOD = '400000000000000000';
const VIP = '500000000000000000';
const ALL_ROLES = [LEVEL_15, ADULT, MOD, VIP];
const command = (name) => commands.find((c) => c.data.name === name);

/** Runs a command as a member with these permissions and roles; returns the first reply. */
async function run(name, { permissions = 0n, roles = [], sub = null, role = null, type = null, serverRoles = ALL_ROLES } = {}) {
  const replies = [];
  await command(name).execute({
    guildId: GUILD,
    guild: { roles: { cache: new Map(serverRoles.map((id) => [id, {}])) } },
    user: { id: '600000000000000000' },
    member: { roles: { cache: new Map(roles.map((id) => [id, {}])) } },
    memberPermissions: new PermissionsBitField(permissions),
    createdTimestamp: 0,
    inCachedGuild: () => true,
    options: {
      getSubcommand: () => sub,
      getRole: () => role && { id: role, toString: () => `<@&${role}>` },
      // Blank for /new, so it stops right after the role check.
      getString: (option) => (option === 'type' ? type : '   '),
    },
    reply: async (r) => replies.push(r.content ?? JSON.stringify(r.embeds)),
    fetchReply: async () => ({ createdTimestamp: 5 }),
    editReply: async () => {},
  });
  return replies[0];
}
const add = (role, type, permissions = P.Administrator) => run('automod', { sub: 'role-add', role, type, permissions });
const remove = (role, options = {}) => run('automod', { sub: 'role-remove', role, permissions: P.Administrator, ...options });

async function assertAllowed(options) {
  assert.match(await run('new', options), /can't be empty/);
  assert.match(await run('ping', options), /Pinging/);
}
async function assertBlocked(options) {
  for (const name of ['new', 'ping']) assert.match(await run(name, options), /🔒/);
}

beforeEach(() => {
  guildData(GUILD).automod = {};
});

test('no roles set: everyone can use the bot', () => assertAllowed());

test('dependent roles: every one is needed', async () => {
  await add(LEVEL_15, 'dependent');
  await add(ADULT, 'dependent');
  await assertBlocked({ roles: [] });
  await assertBlocked({ roles: [LEVEL_15] });
  await assertBlocked({ roles: [ADULT, VIP] });
  await assertAllowed({ roles: [LEVEL_15, ADULT] });
});

test('an independent role is enough without any dependent role', async () => {
  await add(LEVEL_15, 'dependent');
  await add(ADULT, 'dependent');
  await add(MOD, 'independent');
  await add(VIP, 'independent');
  await assertAllowed({ roles: [MOD] });
  await assertAllowed({ roles: [VIP, LEVEL_15] });
  await assertAllowed({ roles: [LEVEL_15, ADULT] });
  await assertBlocked({ roles: [LEVEL_15] });
});

test('only independent roles set: one of them is needed', async () => {
  await add(MOD, 'independent');
  await add(VIP, 'independent');
  await assertBlocked({ roles: [LEVEL_15] });
  await assertAllowed({ roles: [VIP] });
  assert.match(await run('new'), /one of these roles/);
});

test('admins are exempt, other mods are not', async () => {
  await add(LEVEL_15, 'dependent');
  await assertAllowed({ permissions: P.Administrator });
  await assertBlocked({ permissions: P.ManageMessages });
});

test('the message names only the missing roles', async () => {
  await add(LEVEL_15, 'dependent');
  await add(ADULT, 'dependent');
  const message = await run('new', { roles: [LEVEL_15] });
  assert.ok(message.includes(ADULT) && !message.includes(LEVEL_15), message);
});

test('only admins can change the roles', async () => {
  await add(LEVEL_15, 'dependent');
  assert.match(await add(MOD, 'independent', P.ManageMessages), /Only members with/);
  assert.match(await remove(LEVEL_15, { permissions: P.ManageMessages }), /Only members with/);
  const s = automodSettings(GUILD);
  assert.deepEqual([s.independentRoles, s.dependentRoles], [[], [LEVEL_15]]);
});

test('adding a role again as the other kind moves it, and twice does nothing', async () => {
  await add(MOD, 'dependent');
  await add(MOD, 'independent');
  await add(MOD, 'independent');
  const s = automodSettings(GUILD);
  assert.deepEqual([s.independentRoles, s.dependentRoles], [[MOD], []]);
});

test('changes are saved, and removing the last role opens the bot again', async () => {
  await add(LEVEL_15, 'dependent');
  const file = JSON.parse(readFileSync(process.env.ALLEGATIONS_DATA_FILE, 'utf8'));
  assert.deepEqual(file.guilds[GUILD].automod.dependentRoles, [LEVEL_15]);
  assert.match(await remove(VIP), /isn't one of/);
  assert.match(await remove(LEVEL_15), /\*\*Everyone\*\*/);
  await assertAllowed();
});

test('@everyone and too many roles are refused', async () => {
  assert.match(await add(GUILD, 'dependent'), /Everyone has that role/);
  automodSettings(GUILD).dependentRoles = Array.from({ length: LIMITS.accessRoles }, (_, i) => String(700000000000000000n + BigInt(i)));
  assert.match(await add(MOD, 'dependent'), /already 25/);
});

test('a deleted dependent role keeps the bot locked until it is cleared out', async () => {
  await add(LEVEL_15, 'dependent');
  await add(ADULT, 'dependent');
  await add(MOD, 'independent');
  const serverRoles = [LEVEL_15, MOD];
  assert.match(await run('new', { roles: [LEVEL_15], serverRoles }), /was deleted/);
  await assertAllowed({ roles: [MOD], serverRoles });
  assert.match(await remove(null), /None of the roles have been deleted/);
  assert.match(await remove(null, { serverRoles }), /cleared out/);
  await assertAllowed({ roles: [LEVEL_15], serverRoles });
});

test('a role set with the old /automod required-role still counts', async () => {
  guildData(GUILD).automod = { requiredRoleId: LEVEL_15 };
  await assertBlocked();
  await assertAllowed({ roles: [LEVEL_15] });
  assert.equal('requiredRoleId' in automodSettings(GUILD), false);
});

test('damaged role lists are repaired', () => {
  guildData(GUILD).automod = { independentRoles: [MOD, 5, MOD, 'x'], dependentRoles: [MOD, ADULT, null] };
  const s = automodSettings(GUILD);
  assert.deepEqual([s.independentRoles, s.dependentRoles], [[MOD], [ADULT]]);
});

test('/automod status shows who can use the bot', async () => {
  await add(LEVEL_15, 'dependent');
  await add(MOD, 'independent');
  const status = await run('automod', { sub: 'status', permissions: P.ManageMessages });
  assert.ok(status.includes(`have <@&${MOD}>, **or** have <@&${LEVEL_15}>`), status);
});
