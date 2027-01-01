# Open day guide

A USB camera looks down on a model car park with toy cars. Everything runs on the laptop, without internet.

## 1. Build the model

- Board about 60 x 45 cm, matte dark grey, with white lines.
- Two rows of three bays, each about 10 x 5 cm: A1, A2, A3 and B1, B2, B3.
- Camera fixed 60 to 70 cm above, looking straight down. It must not wobble when someone touches the table.
- Place the entrance at the **left-middle of the camera picture**. The app measures the nearest bay from there.
- Add printed detail around the edge (title, trees, arrows). The app uses it to notice that the camera has moved.
- Use your own lamp and keep it in the same place.

## 2. Set up the camera (once)

1. Plug in the camera. Close Zoom, Teams, the Windows Camera app and anything else that could use it.
2. Double-click `Start-EcoPark.cmd`. Keep its window open.
3. Open <http://127.0.0.1:8077/admin> and sign in as `admin`. The password is in `data/local-admin.txt`, unless you changed it.
4. Open **Camera**, choose **Webcam**, enter a number and press **Connect**. 0 is usually the laptop's own camera, so try 1, then 2, then 3. **Write down the number that works.**
5. Remove all cars. Press **Review parking bays** (or **Edit parking bays**).
6. Delete any wrong automatic bays. For each missing bay press **Add missing bay** and click its four corners, close to the white lines.
7. Select each bay, set its **Bay ID** (A1 to B3), and press **Approve** if the button is shown. Only approved bays count as free.
8. Press **Save layout**, then **Start detection**.

The layout is saved as `config/layouts/webcam<number>.json`. Copy that file somewhere safe.

## 3. Detection test (60 readings)

Use the lamp and cars you will bring. In each round, read every bay once empty and once with a car, waiting 2 seconds each time. Use different cars in each round. Write the number of wrong or uncertain readings.

| Round | Empty bays wrong (of 6) | Occupied bays wrong (of 6) | Which car or bay |
|---|---|---|---|
| 1 | | | |
| 2 | | | |
| 3 | | | |
| 4 | | | |
| 5 | | | |
| **Total** | **of 30** | **of 30** | |

**Pass: 2 or fewer wrong in total.** If it fails, change one thing at a time and repeat:

1. Lighting: remove glare and hard shadows.
2. Camera height, and bay corners closer to the lines.
3. Method: on the Camera page change **ensemble** to **cnn**, **hog_svm** or **threshold**. This goes back to ensemble after every reconnect, so write it down.
4. Retraining (README, "Retraining") is the last resort. It needs several uploaded recordings and changes the model for other cameras too.

## 4. Rehearsal checks

- [ ] Full board: the sign shows **No standard spaces**. Remove one car and that bay appears on the sign.
- [ ] Hold a hand over the board for 5 seconds, then remove it. The bays recover by themselves.
- [ ] Unplug the camera. The sign shows **Feed unavailable** after about 4 seconds. Reconnect using section 7.
- [ ] Run for 30 minutes. The picture stays less than about a second behind.
- [ ] Shut down the laptop, turn Wi-Fi off, and start again using only this page.
- [ ] Record a 2-minute video of a good run as a backup and keep a copy on your phone.

After these pass, do not update Windows, Python, Node or the project until the open day is over.

## 5. On the morning

- [ ] Laptop charger, extension lead, camera, lamp, board, cars, tape, backup video
- [ ] Laptop plugged in; sleep and screen-off set to **Never**; notifications off
- [ ] Camera in the same USB port as in rehearsal
- [ ] `Start-EcoPark.cmd` running, then Camera → **Webcam** → your number → **Connect**
- [ ] Bay outlines match the board. If not, **Edit parking bays** and save again.
- [ ] Every bay tested once empty and once with a car
- [ ] Two browser tabs open: **Admin → Camera** (double-click the video for full screen) and <http://127.0.0.1:8077/display?lot=live>

## 6. Two-minute script

1. **Problem:** "Drivers circle a car park looking for a space. That wastes time and fuel."
2. **Try it:** ask the visitor to park a car. The bay turns red and the free count drops.
3. **How it works:** "One camera checks every bay using image processing and two trained models. No sensor is needed in each bay, and it runs on this laptop without internet."
4. **Guidance:** show the sign naming the next space. Fill the board to show there are none left.
5. **Impact:** open **Emissions** and choose **Live camera** at the top. New arrivals can take 10 seconds or more to count.

**Be accurate if asked**

- The CO₂ figures are estimates for full-size car parks. They were not measured on the model.
- For toy cars, quote only your result from section 3. The README figures are for real car parks.
- It detects whether a bay is occupied. It does not read number plates.

## 7. If something goes wrong

| What you see | What to do |
|---|---|
| **Feed unavailable** | Check the USB cable. Camera → **Webcam** → your number → **Connect**. The app does not reconnect by itself. |
| **Cannot open source** | Another program is using the camera, or the number changed. Close other programs, then try 1, 2, 3. |
| Camera connects but the bays are missing | The number changed. Layouts are saved per number. Go back to your usual number or port, or mark the bays again. |
| **The camera view has changed** | Move the camera back. If it stays, press **Edit parking bays**, correct the corners and save. |
| **No standard spaces** but a bay is empty | That bay is uncertain or not approved. Check the lighting, then **Edit parking bays**. |
| **Finish active passes before switching feeds** | Someone holds a reservation. Release it in **Reservations**, or wait for it to expire. |
| App window closed | Double-click `Start-EcoPark.cmd`, then reconnect the camera. |
| Camera is broken | Show **Simulator** in Admin, or Camera → **Recording** with a `camera_demo` clip. |
| Laptop is broken | Play the backup video on your phone. |

## Optional: phone reservations

Only add this if everything above passes. Connect the laptop and phones to one phone hotspot, then run this from the project folder:

```powershell
.\Start-EcoPark.cmd -Lan
```

Use the printed addresses on every device, **including the laptop**, because `127.0.0.1` does not work in this mode. Add `?lot=live` to the driver and entrance addresses. Sign in as admin in the same browser to show the check-in code on the sign. Allow Python on private networks if Windows asks.
