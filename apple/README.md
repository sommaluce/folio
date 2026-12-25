# Folio for Mac, iPhone and iPad

[Folio](https://github.com/proclus381/folio) by proclus381, as an app of its own: it runs offline from the files inside the app, and keeps the library the same on all your devices through a folder in iCloud Drive.

This folder and `js/sync/` were added in this fork. Everything else is proclus381's work. The original has no license yet ([issue #5](https://github.com/proclus381/folio/issues/5)), so ask there before you use it for more than yourself.

## Put it on your devices

You need Xcode 16 or later and an Apple ID. A free one will do.

1. Open `apple/Folio.xcodeproj` in Xcode.
2. Under the target **Folio**, **Signing & Capabilities**, choose your team. If Xcode says the bundle identifier is taken, change it to one of your own.
3. **Mac:** choose **My Mac** at the top and press Run. To keep the app, choose Product, Show Build Folder in Finder, and copy `Folio.app` from `Products/Release` to Applications.
4. **iPhone or iPad:** connect it, choose it at the top, and press Run. The first time, the device asks you to turn on Developer Mode (Settings, Privacy & Security) and to trust your Apple ID (Settings, General, VPN & Device Management).

With a free Apple ID, the app on an iPhone or iPad stops opening after 7 days. Press Run again to renew it. Your books stay. The Mac app is not affected.

## Turn on iCloud

1. On the Mac, open Settings in Folio, press **Choose folder** and pick **iCloud Drive**. Folio makes a folder called `Folio` in it.
2. Wait until that folder shows in the Files app on the iPhone or iPad.
3. There, press **Use my iCloud library** and pick the same place.

Books, covers, highlights, handwriting, bookmarks, your place and your shelves are kept the same. Settings such as the light, the wall and the pens stay with each device. Books count towards your iCloud storage.

Folio syncs while it is open. If you wrote something on one device, give iCloud a moment before you look on the other.

## What happens when two devices disagree

| | |
|---|---|
| Notes on the same page | Both are kept |
| Title, look, shelf, order | The later change counts |
| Your place | Where you read last |
| Deleted on one device | Deleted on all, unless another device wrote in the book since |
| Set in another style | The later style counts, and notes move along |

An open book takes in new notes at once. The rest waits until you shut it.

Don't change the files in the `Folio` folder by hand. For a copy to keep elsewhere, use Backup in the settings.
