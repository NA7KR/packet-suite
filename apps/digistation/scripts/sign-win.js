/**
 * File Name sign-win.js
 * DigiStation
 * Copyright (c) 2026 NA7KR
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 *
 */
/*
 * electron-builder calls this for every .exe it makes (package.json, build.win.signtoolOptions.sign).
 * It does nothing unless WIN_SIGN_SHA1 is set: see installer/windows/SIGNING.md.
 */
const { sign } = require('../../../installer/windows/sign');

exports.default = async configuration => { sign(configuration.path); };
