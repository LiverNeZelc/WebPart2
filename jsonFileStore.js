'use strict';

const fs = require('fs');
const path = require('path');

function createJsonFileStore(filePath) {
    async function read() {
        let contents = '';

        await new Promise((resolve, reject) => {
            const stream = fs.createReadStream(filePath, { encoding: 'utf8' });
            stream.on('data', (chunk) => {
                contents += chunk;
            });
            stream.once('error', reject);
            stream.once('end', resolve);
        });

        const data = JSON.parse(contents);

        if (!Array.isArray(data) || data.some((item) => (
            !item
            || !Number.isSafeInteger(item.id)
            || item.id < 1
            || typeof item.name !== 'string'
            || typeof item.type !== 'string'
            || typeof item.description !== 'string'
        ))) {
            throw new TypeError('Файл данных должен содержать массив алгоритмов с корректными полями');
        }

        return data;
    }

    async function write(data) {
        const temporaryPath = `${filePath}.tmp`;
        const contents = `${JSON.stringify(data, null, 2)}\n`;

        try {
            await new Promise((resolve, reject) => {
                const stream = fs.createWriteStream(temporaryPath, { encoding: 'utf8' });
                stream.once('error', reject);
                stream.once('close', resolve);
                stream.end(contents);
            });

            await fs.promises.rename(temporaryPath, filePath);
        } catch (error) {
            try {
                await fs.promises.unlink(temporaryPath);
            } catch (cleanupError) {
                if (cleanupError.code !== 'ENOENT') {
                    console.error('[algorithm data file] Не удалось удалить временный файл:', cleanupError);
                }
            }

            throw error;
        }
    }

    return { read, write };
}

module.exports = createJsonFileStore;
