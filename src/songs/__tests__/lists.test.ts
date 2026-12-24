import { describe, expect, it } from 'vitest';
import { readLists } from '../lists';
import { artistKeys, OwnSongs, titleKey } from '../sameSong';
import { shopsOf } from '../shops';

const file = (path: string, text: string | Uint8Array<ArrayBuffer>) => ({ path, file: new File([text], path.split('/').at(-1)!) });
const read = async (path: string, text: string | Uint8Array<ArrayBuffer>) => (await readLists([file(path, text)])).lists;

describe('a list of songs', () => {
    it('is read from the files players write', async () => {
        expect(await read('Friday.m3u8', '#EXTM3U\n#EXTINF:245,Lea - Nacht\nC:\\Music\\03 Nacht.flac\n\n#EXTINF:-1,\nhttp://a.b/Fog%20Horn.mp3?x=1\n../Sven - Ufer.wav\n')).toEqual([{ name: 'Friday', songs: [
            { title: 'Nacht', artist: 'Lea', seconds: 245, file: '03 Nacht.flac' },
            { title: 'Fog Horn', artist: '', file: 'Fog Horn.mp3' },
            { title: 'Ufer', artist: 'Sven', file: 'Sven - Ufer.wav' },
        ] }]);
        expect(await read('a.pls', '[playlist]\nFile2=b.mp3\nFile1=/x/a.mp3\nTitle1=Lea - Nacht\nLength1=60\nNumberOfEntries=2\n')).toEqual([{ name: 'a', songs: [{ title: 'Nacht', artist: 'Lea', seconds: 60, file: 'a.mp3' }, { title: 'b', artist: '', file: 'b.mp3' }] }]);
        expect(await read('a.xspf', '<?xml version="1.0"?><playlist xmlns="http://xspf.org/ns/0/"><title>Warm &amp; slow</title><trackList><track><title>Nacht</title><creator>Lea</creator><duration>245000</duration></track></trackList></playlist>')).toEqual([{ name: 'Warm & slow', songs: [{ title: 'Nacht', artist: 'Lea', seconds: 245 }] }]);
    });

    it('is read from the tables services and DJ programs write, whatever is between their fields', async () => {
        expect(await read('liked.csv', '\uFEFF"Track URI","Track Name","Album Name","Artist Name(s)","Duration (ms)"\r\n"x","Nacht, die ""lange""","A","Lea,Sven","245000"\r\n')).toEqual([{ name: 'liked', songs: [{ title: 'Nacht, die "lange"', artist: 'Lea,Sven', seconds: 245 }] }]);
        expect(await read('all.csv', 'Track name;Artist name;Playlist name\nNacht;Lea;Warm\nUfer;Sven;Late\nFog;Mo;Warm')).toMatchObject([{ name: 'Warm', songs: [{ title: 'Nacht' }, { title: 'Fog' }] }, { name: 'Late', songs: [{ title: 'Ufer' }] }]);
        const wide = '#\tTrack Title\tArtist\tBPM\tTime\r\n1\tNacht\tLea\t124\t04:05\r\n';
        const utf16 = new Uint8Array(2 + wide.length * 2);
        utf16.set([0xff, 0xfe]);
        [...wide].forEach((sign, n) => utf16.set([sign.charCodeAt(0), 0], 2 + n * 2));
        expect(await read('set.txt', utf16)).toEqual([{ name: 'set', songs: [{ title: 'Nacht', artist: 'Lea', seconds: 245 }] }]);
    });

    it('is read from plain lines, and a letter is none', async () => {
        expect(await read('set.txt', 'Friday\n1. Lea - Nacht\n[00:12:30] Sven – Ufer\n')).toMatchObject([{ songs: [{ title: 'Nacht', artist: 'Lea' }, { title: 'Ufer', artist: 'Sven' }] }]);
        const words = file('words.txt', 'Dear all,\nthis is no list - or is it?\nBye\nSo long\n');
        const workflow = file('flow.json', '{"nodes":[]}');
        const presets = file('Synth.vst3/presets.csv', 'Name,Bank\nWarm Pad,1\nBass,2\n');
        expect(await readLists([words, workflow, presets])).toEqual({ lists: [], rest: [words, workflow, presets], unnamed: 0 });
    });

    it('is read beside a file that cannot be, and with an endless line in it', async () => {
        const broken = { path: 'gone.m3u', file: Object.assign(new File(['x'], 'gone.m3u'), { arrayBuffer: () => Promise.reject(new Error('gone')) }) };
        const { lists, rest } = await readLists([broken, file('a.m3u', `#EXTM3U\nLea - Nacht.mp3\n${'a '.repeat(500_000)}.mp3\n`)]);
        expect(rest).toEqual([broken]);
        expect(lists[0]!.songs.map(({ title }) => title.length)).toEqual([5, 500]);
        const many = `Title,Artist\n${Array.from({ length: 50_000 }, (_, n) => `Song ${n},Lea`).join('\n')}`;
        const began = performance.now();
        expect((await read('many.csv', many))[0]!.songs).toHaveLength(50_000);
        expect(performance.now() - began).toBeLessThan(2000);
    });
});

describe('an export of YouTube Music', () => {
    const heard = (id: string, title: string, channel: string, header = 'YouTube Music') => ({ header, title, titleUrl: `https://music.youtube.com/watch?v=${id}`, subtitles: [{ name: channel, url: 'https://www.youtube.com/channel/x' }], time: '2026-12-01T10:00:00Z' });

    it('gives the songs heard most, the library, and playlists whose songs are called something there', async () => {
        const history = [heard('aaaaaaaaaaa', 'Watched Nacht', 'Lea - Topic'), heard('bbbbbbbbbbb', 'Watched Sven - Ufer (Official Video)', 'SvenVEVO'), heard('aaaaaaaaaaa', 'Watched Nacht', 'Lea - Topic'), heard('aaaaaaaaaaa', 'Watched Nacht', 'Lea - Topic'), heard('bbbbbbbbbbb', 'Watched Sven - Ufer (Official Video)', 'SvenVEVO'), heard('ccccccccccc', 'Watched a film', 'Cinema', 'YouTube')];
        const { lists, unnamed, rest } = await readLists([
            file('t.zip/Takeout/history/watch-history.json', JSON.stringify(history)),
            file('t.zip/Takeout/playlists/Late night-videos.csv', 'Video ID,Playlist Video Creation Timestamp\naaaaaaaaaaa,2026-01-01\nddddddddddd,2026-01-01\neeeeeeeeeee,2026-01-01\n'),
            file('t.zip/Takeout/music/music library songs.csv', 'Video ID,Song Title,Album Title,Artist Name 1\nddddddddddd,Fog,Sea,Mo\n'),
        ]);
        expect(lists).toEqual([
            { name: 'Most played', songs: [{ title: 'Nacht', artist: 'Lea', times: 3 }, { title: 'Ufer (Official Video)', artist: 'Sven', times: 2 }] },
            { name: 'Library', songs: [{ title: 'Fog', artist: 'Mo' }] },
            { name: 'Late night', songs: [{ title: 'Nacht', artist: 'Lea' }, { title: 'Fog', artist: 'Mo' }] },
        ]);
        expect([unnamed, rest]).toEqual([1, []]);
    });

    it('leaves what came beside it alone, but not what is in it', async () => {
        const history = file('t.zip/Takeout/watch-history.json', JSON.stringify([heard('aaaaaaaaaaa', 'Watched Nacht \ud83d', 'Lea - Topic'), heard('aaaaaaaaaaa', 'Watched Nacht \ud83d', 'Lea - Topic')]));
        const workflow = file('flow.json', '{"nodes":[]}');
        const { lists, rest } = await readLists([history, file('t.zip/Takeout/subscriptions.csv', 'Channel Id,Channel Url\nx,y\n'), workflow, file('Late.m3u', 'Mo - Fog.mp3')]);
        expect(lists.map(({ name }) => name)).toEqual(['Most played', 'Late']);
        expect(rest).toEqual([workflow]);
        expect(() => shopsOf(lists[0]!.songs[0]!)).not.toThrow();
        const page = '<div class="outer-cell"><p>title">YouTube Music<br></p><a href="https://music.youtube.com/watch?v=aaaaaaaaaaa">A&#99999999;B</a><a href="x">Lea - Topic</a></div>';
        expect(await read('watch-history.html', page + page)).toMatchObject([{ songs: [{ title: 'AB' }] }]);
    });

    it('is read in any language, and as a page', async () => {
        const german = ['Nacht', 'Nebel', 'Nacht', 'Nebel'].map((title, n) => heard(`${'ab'[n % 2]!.repeat(11)}`, `„${title}“ angesehen`, 'Lea - Topic'));
        expect(await read('Wiedergabeverlauf.json', JSON.stringify(german))).toMatchObject([{ songs: [{ title: 'Nacht', artist: 'Lea', times: 2 }, { title: 'Nebel', artist: 'Lea', times: 2 }] }]);
        const cell = (service: string, title: string) => `<div class="outer-cell mdl-cell"><div class="mdl-grid"><div class="header-cell"><p class="mdl-typography--title">${service}<br></p></div><div class="content-cell">Watched <a href="https://music.youtube.com/watch?v=aaaaaaaaaaa">${title}</a><br><a href="https://www.youtube.com/channel/x">Lea &amp; Mo - Topic</a><br>Dec 1, 2026</div></div></div>`;
        expect(await read('watch-history.html', `<html><body>${cell('YouTube Music', 'Rock &#39;n&#39; Roll')}${cell('YouTube', 'A film')}${cell('YouTube Music', 'Rock &#39;n&#39; Roll')}</body></html>`)).toEqual([{ name: 'Most played', songs: [{ title: "Rock 'n' Roll", artist: 'Lea & Mo', times: 2 }] }]);
    });
});

describe('the same song', () => {
    it('is known however it is written, and a remix is another', () => {
        const same = ['Teardrop', 'teardrop', 'Teardrop (Remastered 2019)', 'Teardrop - 2011 Remaster', 'Teardrop (Official Video)', 'Teardrop [Extended Mix]', 'Teardrop - Radio Edit', 'Teardrop (feat. Elizabeth Fraser)', 'Teardrop feat. Elizabeth Fraser', 'Teardrop (2011 Remastered Version)'];
        expect([...new Set(same.map(titleKey))]).toEqual(['teardrop']);
        const others = ['Teardrop (Mad Professor Remix)', 'Teardrop (Live)', 'Teardrop, Pt. 2', 'Teardrop (Part 2)', 'Teardrop - Mazaruni Dub'];
        expect(new Set([...others, 'Teardrop'].map(titleKey)).size).toBe(6);
        expect(titleKey('Teardrop - Mad Professor Remix')).toBe(titleKey('Teardrop (Mad Professor Remix) [Official Audio]'));
        expect(titleKey('(You)')).toBe('you');
        for (const live of ['Angel - Live / Remastered 2012', 'Angel (Live; 2012 Remaster)', 'Angel [Live] (Official Video)']) expect(titleKey(live)).toBe(titleKey('Angel (Live)'));
        expect(titleKey('Angel (Explicit Part 2)')).toBe(titleKey('Angel (Part 2)'));
        expect(artistKeys('The Beatles, Beyoncé & JAY-Z feat. Mo')).toEqual(['beatles', 'beyonce', 'jay z', 'mo']);
    });

    it('is found among what is here by its file, its artist, or its length', () => {
        const song = (name: string, artist?: string, seconds?: number, path?: string) => ({ name, artist, seconds, path });
        const [a, b, c] = [song('Nacht', 'Lea & Sven', 200), song('Nacht', 'Mo', 100), song('sven ufer final', undefined, 60, 'sven ufer final.flac')];
        const own = new OwnSongs([a, b, c], ({ path }) => path);
        expect(own.find({ title: 'Nacht', artist: 'Mo' })).toBe(b);
        expect(own.find({ title: 'Nacht (Remaster)', artist: 'Sven' })).toBe(a);
        expect(own.find({ title: 'Nacht', artist: 'Else' })).toBeUndefined();
        expect(own.find({ title: 'Nacht', artist: '', seconds: 101 })).toBe(b);
        expect(own.find({ title: 'Ufer', artist: 'Sven', file: 'Sven Ufer final.flac' })).toBe(c);
    });

    it('is not one that only shares the name of its file, nor a short sound', () => {
        const own = new OwnSongs([{ name: 'Help', artist: 'The Beatles', seconds: 140, path: 'Track 01.mp3' }, { name: 'x', seconds: 200, path: 'Track 02.mp3' }, { name: 'Thunder', seconds: 1.2, path: 'Thunder.wav' }], ({ path }) => path);
        expect(own.find({ title: 'Hello', artist: 'Adele', file: 'Track 01.mp3' })).toBeUndefined();
        expect(own.find({ title: 'Hello', artist: 'Adele', file: 'Track 02.mp3' })).toBeUndefined();
        expect(own.find({ title: 'Thunder', artist: 'Imagine Dragons' })).toBeUndefined();
    });
});

it('is looked for in a shop by its name alone', () => {
    expect(shopsOf({ artist: 'Lea & Mo', title: 'Nacht/Tag (Official Video)' })[0]).toEqual({ name: 'Bandcamp', url: 'https://bandcamp.com/search?q=Lea%20%26%20Mo%20Nacht%20Tag&item_type=t' });
});
