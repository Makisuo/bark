//! The sidebar follows the open row, as Arc's does (measured in Arc 1.171: AX row frames
//! sampled every 4 ms and 120 fps recordings). When another row becomes the open one, by ⌘T, ⌘1–9,
//! Next Tab or a click, the list scrolls just far enough to show the whole row: a row above the
//! viewport lands on its top edge, one below on its bottom edge. A row already in view never moves
//! the list. The scroll covers most of the way in its first frame and is still after about 0.22 s.
use rune::Spring;

/// Arc's scroll to the open row, still after about 0.22 s. Rune's spring takes SwiftUI's response
/// (ω = 2π / response): critically damped, a 250 point scroll is within half a point of its end
/// after 0.22 s on a 0.16 s response, and Rune lets it come to rest there. A spring starts slower
/// than Arc's curve, which covers most of the way in its first frames.
pub(super) const FOLLOW: Spring = Spring::new(0.16, 0.);

/// The list's scroll offset that shows the whole row from `top` to `bottom` (content points, y
/// down) in a viewport `shown` tall now scrolled to `offset`, out of the `max` it scrolls: as
/// little a move as does it. None when the row shows whole already, or the move is under half a
/// point.
pub(super) fn origin(top: f32, bottom: f32, offset: f32, shown: f32, max: f32) -> Option<f32> {
    if shown <= 0. {
        return None;
    }
    let y = if top < offset {
        top
    } else if bottom > offset + shown {
        bottom - shown
    } else {
        return None;
    };
    let y = y.clamp(0., max.max(0.));
    ((y - offset).abs() > 0.5).then_some(y)
}

#[cfg(test)]
mod tests {
    use super::origin;

    // Arc's 41 pt row pitch and an 899 pt viewport, as measured in Arc.
    #[test]
    fn a_row_in_view_never_moves_the_list() {
        assert_eq!(origin(100., 141., 0., 899., 2000.), None);
        // Under one row from either edge is still in view.
        assert_eq!(origin(858., 899., 0., 899., 2000.), None);
        assert_eq!(origin(400., 441., 400., 899., 2000.), None);
    }

    #[test]
    fn a_row_below_lands_on_the_bottom_edge() {
        // Just below: one row's scroll.
        assert_eq!(origin(899., 940., 0., 899., 2000.), Some(41.));
    }

    #[test]
    fn a_row_above_lands_on_the_top_edge() {
        assert_eq!(origin(41., 82., 1000., 899., 2000.), Some(41.));
    }

    #[test]
    fn stays_within_the_list() {
        assert_eq!(origin(-10., 31., 100., 899., 2000.), Some(0.));
        assert_eq!(origin(2950., 2991., 0., 899., 2000.), Some(2000.));
    }

    #[test]
    fn a_hair_is_no_move() {
        assert_eq!(origin(899., 899.4, 0., 899., 2000.), None);
        assert_eq!(origin(10., 20., 0., 0., 2000.), None);
    }

    use crate::{Item, Patch, Tree};
    use rune::{Env, Runtime};

    fn item(id: u64, attrs: &[(&str, &str)], children: &[u64]) -> Item {
        Item {
            id,
            attrs: attrs
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect(),
            tag: if id == 0 { "root" } else { "div" }.into(),
            text: None,
            children: children.to_vec(),
            version: 0,
            gradient: None,
        }
    }
    const ROWS: std::ops::Range<u64> = 3..23;
    fn row(id: u64, open: bool) -> Item {
        row_of(id, open.then_some(id))
    }
    // A row, the open one when it is the row of tab `open` (`follow` names the tab, not the row).
    fn row_of(id: u64, open: Option<u64>) -> Item {
        let mut row = item(id, &[("height", "36")], &[]);
        if let Some(tab) = open {
            row.attrs.insert("follow".into(), format!("tab-{tab}"));
        }
        row
    }
    // A list 220 tall of twenty 36 tall rows, the first open.
    fn sidebar() -> Runtime<Tree> {
        let mut put = vec![
            item(0, &[], &[1]),
            item(
                1,
                &[
                    ("class", "tab-scroll"),
                    ("followList", "1"),
                    ("height", "220"),
                ],
                &ROWS.collect::<Vec<_>>(),
            ),
        ];
        put.extend(ROWS.map(|id| row(id, id == 3)));
        let mut tree = Tree::default();
        tree.apply(Patch { put, drop: vec![] });
        let mut rt = Runtime::new(tree, crate::view, (320., 240.), Env::new(true, 2.));
        rt.poll = Some(crate::motion::poll);
        rt.frame(0.);
        advance(&mut rt, 60);
        rt
    }
    fn advance(rt: &mut Runtime<Tree>, frames: usize) {
        for _ in 0..frames {
            rt.frame(1. / 120.);
        }
    }
    fn open(rt: &mut Runtime<Tree>, from: u64, to: u64) {
        let put = vec![row(from, false), row(to, true)];
        rt.update(move |tree, tx| {
            tree.receive(Patch { put, drop: vec![] });
            tree.follow_focus(tx);
        });
    }
    fn top(rt: &Runtime<Tree>, key: u64) -> f32 {
        let key = key.to_string();
        rt.elements()
            .into_iter()
            .find(|e| e.key.as_deref() == Some(key.as_str()))
            .map(|e| e.rect[1])
            .unwrap()
    }

    #[test]
    fn the_list_glides_just_far_enough_to_show_a_new_open_row() {
        let mut rt = sidebar();
        let list = top(&rt, 1);
        assert_eq!(top(&rt, 3), list);
        open(&mut rt, 3, 15);
        // Two frames before it starts: one lays the row out, the next hears where.
        advance(&mut rt, 2);
        let start = top(&rt, 15);
        // A tenth of a second in, it is on its way and not there yet.
        advance(&mut rt, 10);
        let early = top(&rt, 15);
        assert!(early < start - 1., "{early} has not left {start}");
        // Still by about 0.22 s, as Arc's: 27 frames at 120 Hz.
        advance(&mut rt, 17);
        // It lands on the bottom edge, no further.
        let landed = top(&rt, 15) + 36. - (list + 220.);
        assert!(
            landed.abs() < 1.,
            "row 15 ends {landed} from the list's foot"
        );
        assert!(
            early > top(&rt, 15) + 1.,
            "{early} is already where it lands a tenth of a second in"
        );
    }

    #[test]
    fn a_row_in_view_leaves_the_list_where_it_is() {
        let mut rt = sidebar();
        let before = top(&rt, 3);
        open(&mut rt, 3, 6);
        advance(&mut rt, 60);
        assert_eq!(top(&rt, 3), before);
    }

    #[test]
    fn a_tab_opened_behind_the_page_comes_into_view_and_the_open_row_stays() {
        let mut rt = sidebar();
        let list = top(&rt, 1);
        let put = vec![item(18, &[("height", "36"), ("followBehind", "1")], &[])];
        rt.update(move |tree, tx| {
            tree.receive(Patch { put, drop: vec![] });
            tree.follow_focus(tx);
        });
        advance(&mut rt, 60);
        let landed = top(&rt, 18) + 36. - (list + 220.);
        assert!(
            landed.abs() < 1.,
            "row 18 ends {landed} from the list's foot"
        );
        assert_eq!(rt.state.follow, Some(3));
    }

    #[test]
    fn a_page_patching_as_the_row_opens_does_not_cut_the_glide_short() {
        let mut rt = sidebar();
        let list = top(&rt, 1);
        open(&mut rt, 3, 15);
        // A loading page patches the sidebar every frame (its title, its spinner): still patches.
        let mut early = None;
        for frame in 0..30 {
            rt.update(move |tree, _| {
                tree.receive(Patch {
                    put: vec![item(
                        10,
                        &[("height", "36"), ("title", &frame.to_string())],
                        &[],
                    )],
                    drop: vec![],
                })
            });
            advance(&mut rt, 1);
            if frame == 4 {
                early = Some(top(&rt, 15));
            }
        }
        let landed = top(&rt, 15) + 36. - (list + 220.);
        assert!(
            landed.abs() < 1.,
            "row 15 ends {landed} from the list's foot"
        );
        let early = early.unwrap();
        assert!(
            early > top(&rt, 15) + 1.,
            "{early} is already where it lands"
        );
    }

    #[test]
    fn a_row_opened_again_after_a_favorite_comes_back_into_view() {
        let mut rt = sidebar();
        let list = top(&rt, 1);
        open(&mut rt, 3, 15);
        advance(&mut rt, 60);
        // A Favorite opens: no row in the list is the open one.
        let put = vec![row(15, false)];
        rt.update(move |tree, tx| {
            tree.receive(Patch { put, drop: vec![] });
            tree.follow_focus(tx);
        });
        advance(&mut rt, 10);
        // The list is scrolled back to the top, and the row opened again.
        rt.update(|_, tx| tx.scroll_to("1", 0., 0.));
        advance(&mut rt, 60);
        assert!((top(&rt, 3) - list).abs() < 1.);
        let put = vec![row(15, true)];
        rt.update(move |tree, tx| {
            tree.receive(Patch { put, drop: vec![] });
            tree.follow_focus(tx);
        });
        advance(&mut rt, 60);
        let landed = top(&rt, 15) + 36. - (list + 220.);
        assert!(
            landed.abs() < 1.,
            "row 15 ends {landed} from the list's foot"
        );
    }

    #[test]
    fn a_row_opened_while_the_list_still_glides_lands_where_it_should() {
        let mut rt = sidebar();
        let list = top(&rt, 1);
        open(&mut rt, 3, 22);
        // ⌘1 while the list is still on its way down to row 22.
        advance(&mut rt, 6);
        open(&mut rt, 22, 3);
        advance(&mut rt, 60);
        assert!(
            (top(&rt, 3) - list).abs() < 1.,
            "row 3 ends {} from the list's top",
            top(&rt, 3) - list
        );
    }

    #[test]
    fn a_row_that_stops_being_open_before_its_glide_is_not_brought_in() {
        let mut rt = sidebar();
        let list = top(&rt, 1);
        open(&mut rt, 3, 20);
        // A Favorite opens on the next frame: no row in the list is the open one.
        advance(&mut rt, 1);
        let put = vec![row(20, false)];
        rt.update(move |tree, tx| {
            tree.receive(Patch { put, drop: vec![] });
            tree.follow_focus(tx);
        });
        advance(&mut rt, 60);
        assert!((top(&rt, 3) - list).abs() < 1.);
    }

    #[test]
    fn a_hidden_sidebar_shows_the_row_opened_while_it_was_away() {
        let mut put = vec![
            item(0, &[], &[2]),
            item(2, &[("class", "sidebar"), ("height", "240")], &[1]),
            item(
                1,
                &[
                    ("class", "tab-scroll"),
                    ("followList", "1"),
                    ("height", "220"),
                ],
                &ROWS.collect::<Vec<_>>(),
            ),
        ];
        put.extend(ROWS.map(|id| row(id, id == 3)));
        let mut tree = Tree::default();
        tree.apply(Patch { put, drop: vec![] });
        let mut rt = Runtime::new(tree, crate::view, (320., 240.), Env::new(true, 2.));
        rt.poll = Some(crate::motion::poll);
        rt.frame(0.);
        advance(&mut rt, 60);
        let list = top(&rt, 1);
        let sidebar = |hidden: bool| {
            let mut attrs = vec![("class", "sidebar"), ("height", "240")];
            if hidden {
                attrs.push(("hidden", "1"));
            }
            item(2, &attrs, &[1])
        };
        let put = vec![sidebar(true)];
        rt.update(move |tree, _| tree.receive(Patch { put, drop: vec![] }));
        advance(&mut rt, 10);
        open(&mut rt, 3, 20);
        advance(&mut rt, 60);
        let put = vec![sidebar(false)];
        rt.update(move |tree, tx| {
            tree.receive(Patch { put, drop: vec![] });
            tree.follow_focus(tx);
        });
        advance(&mut rt, 60);
        let landed = top(&rt, 20) + 36. - (list + 220.);
        assert!(
            landed.abs() < 1.,
            "row 20 ends {landed} from the list's foot"
        );
        // A tab opened behind the page while it is away is the one it shows when it is back.
        let put = vec![sidebar(true)];
        rt.update(move |tree, _| tree.receive(Patch { put, drop: vec![] }));
        rt.update(|_, tx| tx.scroll_to("1", 0., 0.));
        advance(&mut rt, 60);
        let put = vec![item(22, &[("height", "36"), ("followBehind", "1")], &[])];
        rt.update(move |tree, tx| {
            tree.receive(Patch { put, drop: vec![] });
            tree.follow_focus(tx);
        });
        advance(&mut rt, 60);
        let put = vec![sidebar(false)];
        rt.update(move |tree, tx| {
            tree.receive(Patch { put, drop: vec![] });
            tree.follow_focus(tx);
        });
        advance(&mut rt, 60);
        let landed = top(&rt, 22) + 36. - (list + 220.);
        assert!(
            landed.abs() < 1.,
            "row 22 ends {landed} from the list's foot"
        );
    }

    #[test]
    fn a_virtual_row_scrolled_off_and_back_is_found_where_it_is_now() {
        // Sixty rows: the list mounts only those near the viewport.
        let rows: Vec<u64> = (3..63).collect();
        let mut put = vec![
            item(0, &[], &[1]),
            item(
                1,
                &[
                    ("class", "tab-scroll"),
                    ("followList", "1"),
                    ("height", "220"),
                ],
                &[2],
            ),
            item(2, &[("virtual", "1")], &rows),
        ];
        put.extend(rows.iter().map(|&id| row(id, id == 3)));
        let mut tree = Tree::default();
        tree.apply(Patch { put, drop: vec![] });
        let mut rt = Runtime::new(tree, crate::view, (320., 240.), Env::new(true, 2.));
        rt.poll = Some(crate::motion::poll);
        rt.frame(0.);
        advance(&mut rt, 60);
        let list = top(&rt, 1);
        open(&mut rt, 3, 50);
        advance(&mut rt, 60);
        open(&mut rt, 50, 3);
        advance(&mut rt, 60);
        assert_eq!(top(&rt, 3), list);
        // Row 50 was last drawn in view; it has been scrolled off since.
        open(&mut rt, 3, 50);
        advance(&mut rt, 60);
        let landed = top(&rt, 50) + 36. - (list + 220.);
        assert!(
            landed.abs() < 1.,
            "row 50 ends {landed} from the list's foot"
        );
    }

    #[test]
    fn the_open_tab_moving_to_another_row_leaves_the_list_where_it_is() {
        // A shut folder shows its open tab under its header (row 3); opened, the tab's own row in the
        // folder (row 20, far down) is the open one. It is the same tab: the list stays.
        let mut rt = sidebar();
        let list = top(&rt, 1);
        let put = vec![row(3, false), row_of(20, Some(3))];
        rt.update(move |tree, tx| {
            tree.receive(Patch { put, drop: vec![] });
            tree.follow_focus(tx);
        });
        advance(&mut rt, 60);
        assert!(
            (top(&rt, 3) - list).abs() < 1.,
            "the list moved {}",
            list - top(&rt, 3)
        );
        assert_eq!(rt.state.follow, Some(20));
        // And shut again, back under the header.
        let put = vec![row_of(20, None), row(3, true)];
        rt.update(move |tree, tx| {
            tree.receive(Patch { put, drop: vec![] });
            tree.follow_focus(tx);
        });
        advance(&mut rt, 60);
        assert!((top(&rt, 3) - list).abs() < 1.);
        // Another tab opened is news as ever.
        open(&mut rt, 3, 15);
        advance(&mut rt, 60);
        let landed = top(&rt, 15) + 36. - (list + 220.);
        assert!(
            landed.abs() < 1.,
            "row 15 ends {landed} from the list's foot"
        );
    }

    #[test]
    fn a_sidebar_hidden_and_shown_again_with_nothing_new_stays_where_it_was_left() {
        let mut put = vec![
            item(0, &[], &[2]),
            item(2, &[("class", "sidebar"), ("height", "240")], &[1]),
            item(
                1,
                &[
                    ("class", "tab-scroll"),
                    ("followList", "1"),
                    ("height", "220"),
                ],
                &ROWS.collect::<Vec<_>>(),
            ),
        ];
        put.extend(ROWS.map(|id| row(id, id == 3)));
        let mut tree = Tree::default();
        tree.apply(Patch { put, drop: vec![] });
        let mut rt = Runtime::new(tree, crate::view, (320., 240.), Env::new(true, 2.));
        rt.poll = Some(crate::motion::poll);
        rt.frame(0.);
        advance(&mut rt, 60);
        let list = top(&rt, 1);
        // A tab opened behind comes into view, and the person scrolls back up.
        let put = vec![item(22, &[("height", "36"), ("followBehind", "1")], &[])];
        rt.update(move |tree, tx| {
            tree.receive(Patch { put, drop: vec![] });
            tree.follow_focus(tx);
        });
        advance(&mut rt, 60);
        rt.update(|_, tx| tx.scroll_to("1", 0., 0.));
        advance(&mut rt, 60);
        assert!((top(&rt, 3) - list).abs() < 1.);
        // ⌘S twice: nothing opened while it was away, so nothing is brought back into view.
        for hidden in [true, false] {
            let mut attrs = vec![("class", "sidebar"), ("height", "240")];
            if hidden {
                attrs.push(("hidden", "1"));
            }
            let put = vec![item(2, &attrs, &[1])];
            rt.update(move |tree, tx| {
                tree.receive(Patch { put, drop: vec![] });
                tree.follow_focus(tx);
            });
            advance(&mut rt, 60);
        }
        assert!(
            (top(&rt, 3) - list).abs() < 1.,
            "the list moved {}",
            list - top(&rt, 3)
        );
    }

    #[test]
    fn a_row_opened_as_the_person_scrolls_comes_in_once_they_stop() {
        let mut rt = sidebar();
        let list = top(&rt, 1);
        let (x, y) = (40., list + 100.);
        rt.pointer_move(x, y);
        rt.wheel_event(rune::WheelEvent::new(0., -20.).at(x, y).precise(true));
        advance(&mut rt, 30);
        let scrolled = top(&rt, 3);
        open(&mut rt, 3, 20);
        // While the wheel is fresh (0.6 s), the list is theirs.
        advance(&mut rt, 36);
        assert!(
            (top(&rt, 3) - scrolled).abs() < 1.,
            "the list moved {} under the wheel",
            scrolled - top(&rt, 3)
        );
        // Then the row they opened (⌘1–9 right after a scroll) comes in, to the list's bottom edge.
        advance(&mut rt, 60);
        let bottom = top(&rt, 20) + 36.;
        assert!(
            (bottom - (list + 220.)).abs() < 1.,
            "the open row ends at {bottom}, not the list's bottom edge {}",
            list + 220.
        );
    }

    #[test]
    fn a_row_on_its_way_in_keeps_coming_when_its_tab_moves_to_another_row() {
        // Tab 20 opened; before its glide starts, its folder re-draws it as row 21, the old row
        // first in the patch. It is the same tab, still to be brought in: the list brings in row 21.
        let mut rt = sidebar();
        let list = top(&rt, 1);
        open(&mut rt, 3, 20);
        let put = vec![row_of(20, None), row_of(21, Some(20))];
        rt.update(move |tree, tx| {
            tree.receive(Patch { put, drop: vec![] });
            tree.follow_focus(tx);
        });
        advance(&mut rt, 60);
        let landed = top(&rt, 21) + 36. - (list + 220.);
        assert!(
            landed.abs() < 1.,
            "row 21 ends {landed} from the list's bottom edge"
        );
    }
}
