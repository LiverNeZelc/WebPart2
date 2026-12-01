'use strict';

const fs = require('fs');

function createCriticalLogger(filePath) {
    function write(line) {
        return new Promise((resolve, reject) => {
            let stream;

            try {
                stream = fs.createWriteStream(filePath, { flags: 'a', encoding: 'utf8' });
            } catch (error) {
                error.isCriticalLogError = true;
                return reject(error);
            }

            stream.once('error', (error) => {
                error.isCriticalLogError = true;
                reject(error);
            });
            stream.once('finish', resolve);
            stream.end(`${line}\n`);
        });
    }

    return { write };
}

module.exports = createCriticalLogger;
