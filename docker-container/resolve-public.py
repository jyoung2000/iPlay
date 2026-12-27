"""Read public video IDs only. Never accept credentials, flags or arbitrary URLs."""
import json
import os
import re
import sys

# Same guard and isolated environment as the other media helpers. Missing
# sitecustomize must fail closed before the extractor can make a request.
if os.path.realpath(getattr(sys.modules.get('sitecustomize'), '__file__', '')) != '/app/guard/sitecustomize.py':
    raise SystemExit(1)

import yt_dlp


class Log:
    reason = 'unavailable'

    def debug(self, message):
        pass

    def warning(self, message):
        pass

    def error(self, message):
        if re.search(r'not a bot|HTTP (?:Error )?429\b|too many requests', message, re.I):
            self.reason = 'limited'
        elif re.search(r'confirm your age|inappropriate for some users', message, re.I):
            self.reason = 'age-verification'


log = Log()
options = {
    'logger': log, 'quiet': True, 'cachedir': False, 'noplaylist': True,
    'socket_timeout': 10, 'retries': 1, 'extractor_retries': 1,
    # The progressive endpoint cannot play manifests. HLS has its own route.
    'extractor_args': {'youtube': {'skip': ['hls', 'dash']}},
    'format': 'bestaudio[protocol=https]/bestaudio[protocol=http]/best[protocol=https]/best[protocol=http]',
}


def resolve(client, url):
    if not re.fullmatch(r'https://(?:(?:www|music)\.)?youtube\.com/watch\?v=[\w-]{11}', url, re.ASCII):
        return {'error': 'invalid'}
    log.reason = 'unavailable'
    try:
        item = client.extract_info(url, download=False)
        return {key: item.get(key) for key in
                ('url', 'http_headers', 'ext', 'acodec', 'vcodec', 'protocol', 'duration')}
    except yt_dlp.utils.DownloadError:
        return {'error': log.reason}
    finally:
        client.cookiejar.clear()


with yt_dlp.YoutubeDL(options) as client:
    for request in sys.stdin:
        print(json.dumps(resolve(client, request.strip())), flush=True)
