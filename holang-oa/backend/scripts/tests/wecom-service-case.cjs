'use strict';

// Each invocation has a fresh module/token cache and an allowlisted environment.
const assert = require('node:assert/strict');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const jwt = require('jsonwebtoken');

async function main() {
  const calls = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    assert.equal(url.origin, 'https://qyapi.weixin.qq.com');
    calls.push(url);
    let data;
    if (url.pathname.endsWith('/gettoken')) {
      const secret = url.searchParams.get('corpsecret');
      assert.ok(['fixture-directory', 'fixture-oauth'].includes(secret));
      data = { errcode: 0, access_token: `${secret}-token`, expires_in: 7200 };
    } else if (url.pathname.endsWith('/department/list')) {
      assert.equal(url.searchParams.get('access_token'), 'fixture-directory-token');
      data = { errcode: 0, department: [{ id: 1, name: 'Fixture Department', parentid: 0 }] };
    } else if (url.pathname.endsWith('/user/list')) {
      assert.equal(url.searchParams.get('access_token'), 'fixture-directory-token');
      data = { errcode: 0, userlist: [{ userid: 'fixture-wecom', name: 'Fixture OAuth', department: [1], direct_leader: [] }] };
    } else if (url.pathname.endsWith('/user/getuserinfo')) {
      assert.equal(url.searchParams.get('access_token'), 'fixture-oauth-token');
      data = { errcode: 0, UserId: 'fixture-wecom', DeviceId: 'fixture-device' };
    } else if (url.pathname.endsWith('/user/get')) {
      assert.equal(url.searchParams.get('access_token'), 'fixture-oauth-token');
      data = { errcode: 0, userid: 'fixture-wecom', name: 'Fixture OAuth', department: [1], email: 'oauth@example.invalid' };
    } else {
      throw new Error(`Unexpected mocked endpoint: ${url.pathname}`);
    }
    return { json: async () => data };
  };

  const directory = require(path.join(process.env.OA_TEST_DIST, 'services/wecom.service.js'));
  const oauth = require(path.join(process.env.OA_TEST_DIST, 'services/wecom-oauth.service.js'));
  assert.equal(calls.length, 0, 'import must not make a network request');
  const hasDirectory = Boolean(process.env.WECOM_CORPSECRET?.trim());
  const hasOauth = Boolean(process.env.WECOM_OAUTH_SECRET?.trim());
  assert.equal(oauth.isWecomLoginEnabled(), hasOauth);
  const unavailable = (error) => error.name === 'AppError' && error.statusCode === 503;
  const db = new DatabaseSync(process.env.OA_TEST_DB);
  const beforeUsers = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;

  if (!hasDirectory) {
    await assert.rejects(directory.getDepartments(), unavailable);
    await assert.rejects(directory.getUsers(), unavailable);
    await assert.rejects(directory.getContacts(), unavailable);
    assert.equal(calls.length, 0, 'missing directory config must fail before fetch');
  } else {
    const departments = await directory.getDepartments();
    assert.equal(departments[0].name, 'Fixture Department');
    const result = await directory.getDirectorySnapshot();
    assert.equal(result.list[0].mainDepartment, 'Fixture Department');
    assert.equal(result.reporting[0].userid, 'fixture-wecom');
  }

  const beforeOAuthCalls = calls.length;
  if (!hasOauth) {
    assert.throws(() => oauth.buildOAuthUrl('fixture-state'), unavailable);
    await assert.rejects(oauth.getUserInfoByCode('fixture-code'), unavailable);
    await assert.rejects(oauth.getUserDetail('fixture-wecom'), unavailable);
    await assert.rejects(oauth.loginWithWecom('fixture-code'), unavailable);
    assert.equal(calls.length, beforeOAuthCalls, 'missing OAuth config must fail before fetch');
  } else {
    const authorizeUrl = new URL(oauth.buildOAuthUrl('fixture-state'));
    const desktop = new URL(oauth.buildOAuthUrl('fixture-state', true));
    assert.equal(desktop.origin, 'https://login.work.weixin.qq.com');
    assert.equal(desktop.searchParams.get('login_type'), 'CorpApp');
    assert.equal(desktop.searchParams.get('state'), 'fixture-state');
    assert.equal(desktop.searchParams.get('redirect_uri'), authorizeUrl.searchParams.get('redirect_uri'));
    assert.equal(authorizeUrl.searchParams.get('state'), 'fixture-state');
    assert.equal(authorizeUrl.searchParams.get('appid'), 'fixture-corp');
    assert.equal(authorizeUrl.searchParams.get('redirect_uri'), 'https://example.invalid/callback');
    assert.deepEqual(await oauth.getUserInfoByCode('fixture-code'), { userId: 'fixture-wecom', deviceId: 'fixture-device' });
    await oauth.getUserDetail('fixture-wecom');
    const loggedIn = await oauth.loginWithWecom('fixture-code');
    assert.equal(loggedIn.user.id, 'fixture-oauth-user');
    assert.equal(loggedIn.user.isNew, false);
    assert.equal(jwt.verify(loggedIn.token, process.env.JWT_SECRET).id, 'fixture-oauth-user');
  }

  const tokenRequests = calls.filter((url) => url.pathname.endsWith('/gettoken'));
  assert.equal(tokenRequests.length, Number(hasDirectory) + Number(hasOauth), 'one cached token per configured capability');
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM users').get().count, beforeUsers, 'no automatic registration in fixture cases');
  db.close();
  console.log(`PASS service matrix: ${process.env.OA_TEST_CASE}`);
}

main().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
