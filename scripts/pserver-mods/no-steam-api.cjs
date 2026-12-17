"use strict";

/**
 * Private-server mod: skip Steam Web API initialization.
 *
 * The standalone backend waits for api.steampowered.com during startup when
 * STEAM_KEY is set. Token/password authentication is provided by
 * screepsmod-auth, so Staging servers without Steam network access can load this
 * mod to let the game server bind its port immediately.
 *
 * Install: copy to <server>/mods/no-steam-api.cjs and add
 * "mods/no-steam-api.cjs" to <server>/mods.json.
 */
module.exports = function () {
  const steamApi = require("steam-webapi");
  steamApi.ready = function (first, second) {
    const callback = typeof first === "function" ? first : second;
    if (typeof callback === "function") callback(null);
  };
};
