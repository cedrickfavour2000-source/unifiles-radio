# Radio for UniFiles

A UniFiles media plugin (API v3) with two kinds of radio:

- **Song radio**: Apple-Music-style endless stations from any song, built on YouTube Music's radio mixes. Search a song, tap "<song> Radio".
- **Live stations**: thousands of real FM/internet stations from the open [Radio Browser](https://www.radio-browser.info) directory. Hand-picked, music-first rows like Apple Music radio: Hits, Throwback, Hip-Hop & R&B, Pop, Country, Dance, Chill & Lo-fi, Indie & Alternative, Rock. Plus genre folders and search across the open directory.

## Install
In UniFiles: Media → Media sources → + → Install plugin, paste:

```
https://github.com/cedrickfavour2000-source/unifiles-radio/releases/latest/download/manifest.json
```

## Notes
- Live streams play only from allowlisted hosts (see `playbackHosts`); stations on other hosts are hidden rather than failing. HTTP streams are upgraded to HTTPS.
- Song radio code is adapted from [monokaijs/unifiles-youtube-music](https://github.com/monokaijs/unifiles-youtube-music) (MIT).
