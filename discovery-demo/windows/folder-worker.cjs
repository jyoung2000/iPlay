'use strict';
const { parentPort, workerData } = require('node:worker_threads');
const { createFolderImport } = require('./folder-import.cjs');
parentPort.postMessage(createFolderImport({ exts: workerData.exts }).scan(workerData.full));
