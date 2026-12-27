"""Private stdin/stdout for the app's anonymous progressive audio resolver."""
import json
import re
import sys

sys.path.insert(0, sys.argv[1])
import yt_dlp
from yt_dlp.extractor.youtube import YoutubeIE  # Import before the first selection.


class Log:
    def debug(self, message):
        pass

    def warning(self, message):
        pass

    def error(self, message):
        if not message.startswith('ERROR:'):
            return
        if re.search(r'not a bot|HTTP (?:Error )?429\b|too many requests', message, re.I):
            self.reason = 'limited'
        elif message.startswith('ERROR: [youtube') and re.search(
                r'confirm your age|inappropriate for some users', message, re.I):
            self.reason = 'age'


log = Log()
options = {
    'quiet': True, 'logger': log, 'cachedir': False, 'noplaylist': True,
    'socket_timeout': 8, 'extractor_retries': 1, 'retries': 1,
    'extractor_args': {'youtube': {'player_client': [sys.argv[2]], 'skip': ['hls', 'dash']}},
    'format': 'bestaudio[protocol=https]/bestaudio[protocol=http]/best[protocol=https]/best[protocol=http]',
}


def resolve(client, url):
    if not re.fullmatch(r'https://(?:www|music)\.youtube\.com/watch\?v=[\w-]{11}', url, re.ASCII):
        return 'invalid'
    log.reason = 'unavailable'
    try:
        item = client.extract_info(url, download=False)
        return json.dumps({key: item.get(key) for key in
                           ('url', 'http_headers', 'ext', 'acodec', 'vcodec', 'protocol')})
    except yt_dlp.utils.DownloadError:
        return log.reason
    finally:
        client.cookiejar.clear()


with yt_dlp.YoutubeDL(options) as client:
    for line in sys.stdin:
        print(resolve(client, line.rstrip('\n')), flush=True)
