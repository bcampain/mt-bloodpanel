# Heading font

Put a font here as `heading.woff2` and BloodPanel uses it for its headings. Without one, headings use the device's own font.

Git and the Docker build both ignore everything else in this folder, because most fonts can't be shared. So copy the file to each machine that runs BloodPanel:

```
scp fonts/heading.woff2 <server>:<path to mt-bloodpanel>/fonts/
```

The container reads this folder directly, so a new font doesn't need a rebuild. Browsers keep the old one for up to a day.

## Making heading.woff2

From a `.ttf` or `.otf`, with [fonttools](https://github.com/fonttools/fonttools):

```
pip install fonttools brotli
fonttools ttLib.woff2 compress -o heading.woff2 YourFont.ttf
```

A `.ttc` holds several fonts, so pick one by its number, counting from 0:

```
python3 -c "
from fontTools.ttLib import TTCollection
font = TTCollection('YourFont.ttc').fonts[1]
font.flavor = 'woff2'
font.save('heading.woff2')"
```
