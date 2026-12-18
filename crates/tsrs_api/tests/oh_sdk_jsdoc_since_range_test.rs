#[expect(dead_code, reason = "This target uses only part of the shared integration helper module.")]
#[path = "integration/common/mod.rs"]
mod common;

use common::*;
use std::sync::Arc;
use tsrs_api::{SessionOptions, embedded::Compiler};
use tsrs_core::{CompilerOptions, Tristate};
use tsrs_vfs::{FS, bundled, osvfs};

const WARNING: u8 = tsrs_diagnostics::Category::Warning as u8;
const ERROR: u8 = tsrs_diagnostics::Category::Error as u8;

fn sdk_diagnostics(
    declarations: &str,
    source: &str,
    configure: impl FnOnce(&TempDir, &str, &mut CompilerOptions),
) -> Vec<(u8, String)> {
    let dir = TempDir::new("oh-sdk-jsdoc-since-range");
    let sdk = dir.write("sdk/ets-loader/declarations/common.d.ts", declarations);
    let entry = dir.write("entry/src/main/ets/pages/Index.ets", source);
    let fs: Arc<dyn FS> = Arc::new(bundled::wrap_fs(osvfs::fs()));
    let service =
        Compiler::new(SessionOptions::new(dir.dir(), bundled::lib_path(), Arc::clone(&fs), false))
            .unwrap();
    let mut options = CompilerOptions {
        no_emit: Tristate::True,
        skip_lib_check: Tristate::True,
        strict_null_checks: Tristate::True,
        ets_loader_path: dir.path("sdk/ets-loader"),
        compile_sdk_version: Some(17.0),
        oh_compile_mode: "moduleJson".into(),
        oh_project_root_path: dir.dir(),
        oh_module_path: dir.path("entry"),
        oh_all_module_paths: Some(vec![sdk.clone()]),
        ..Default::default()
    };
    configure(&dir, &entry, &mut options);
    let program = service.create_program(&[sdk, entry], options, fs).unwrap();
    program
        .semantic_diagnostics()
        .unwrap()
        .into_iter()
        .filter(|diagnostic| diagnostic.code == 28007)
        .map(|diagnostic| (diagnostic.category, diagnostic.text))
        .collect()
}

#[test]
fn atomicservice_accepts_open_since_tags_and_rejects_missing_or_out_of_range() {
    // Upstream `api_check_utils.ts::extractVersionRange` and
    // `checkAtomicserviceValue`: single-version `@atomicservice [since N]` tags
    // have no upper bound and remain supported, while missing tags and closed
    // ranges excluding `compileSdkVersion` still fail with 11706010.
    let declarations = r#"
/** @atomicservice */
declare function bareAtomic(): void;
/** @atomicservice [since 11] */
declare function openSinceAtomic(): void;
/** @atomicservice [since 26.0.0] */
declare function openMsfAtomic(): void;
/** @atomicservice [since 11 - 20] */
declare function inRangeAtomic(): void;
/** @atomicservice [since 11 - 11] */
declare function expiredRangeAtomic(): void;
/** @since 7 */
declare function unsupportedAtomic(): void;
"#;
    let source = r#"
bareAtomic();
openSinceAtomic();
openMsfAtomic();
inRangeAtomic();
expiredRangeAtomic();
unsupportedAtomic();
"#;
    let api17 = sdk_diagnostics(declarations, source, |_, _, options| {
        options.oh_bundle_type = "atomicService".into();
        options.compile_sdk_version = Some(17.0);
    });
    assert_eq!(
        api17,
        vec![
            (
                ERROR,
                "11706010#'expiredRangeAtomic' can't support atomicservice application.".into(),
            ),
            (ERROR, "11706010#'unsupportedAtomic' can't support atomicservice application.".into(),),
        ]
    );

    // At API 11, `[since 11 - 11]` intersects `compileSdkVersion`.
    let api11 = sdk_diagnostics(declarations, source, |_, _, options| {
        options.oh_bundle_type = "atomicService".into();
        options.compile_sdk_version = Some(11.0);
    });
    assert_eq!(
        api11,
        vec![(
            ERROR,
            "11706010#'unsupportedAtomic' can't support atomicservice application.".into(),
        )]
    );
}

#[test]
fn form_and_crossplatform_follow_same_open_and_bounded_since_range_rules() {
    // Upstream `checkFormValue` and `checkCrossplatformValueMerge` share the
    // same `extractVersionRange` / `checkVersionRangeIntersection` contract.
    let declarations = r#"
/** @form [since 9] @crossplatform [since 10] */
declare function supportedOpen(): void;
/** @form [since 9 - 11] @crossplatform [since 10 - 11] */
declare function expiredRange(): void;
/** @since 7 */
declare function missingTags(): void;
"#;
    let source = "supportedOpen(); expiredRange(); missingTags();";

    let form = sdk_diagnostics(declarations, source, |_, entry, options| {
        options.oh_card_entry_files = Some(vec![entry.to_string()]);
    });
    assert_eq!(
        form,
        vec![
            (ERROR, "11706006#'expiredRange' can't support form application.".into(),),
            (ERROR, "11706006#'missingTags' can't support form application.".into(),),
        ]
    );

    let crossplatform = sdk_diagnostics(declarations, source, |_, _, options| {
        options.oh_crossplatform = Tristate::True;
    });
    assert_eq!(
        crossplatform,
        vec![
            (ERROR, "11706007#'expiredRange' can't support crossplatform application.".into(),),
            (ERROR, "11706007#'missingTags' can't support crossplatform application.".into(),),
        ]
    );
}

#[test]
fn forbidden_presence_tags_remain_active_for_open_since_and_skip_expired_ranges() {
    // Upstream `checkSystemApiValue`, `checkTestValue`, `checkFaModelOnlyValue`,
    // and `checkStageModuleValue`: when `extractVersionRange` returns undefined
    // (including single-version `[since N]`), the tag still applies; only a
    // closed `[since start - end]` outside `compileSdkVersion` is skipped.
    let declarations = r#"
/** @famodelonly [since 12] */
declare function faOpen(): void;
/** @famodelonly [since 9 - 10] */
declare function faExpired(): void;
/** @stagemodelonly [since 12] */
declare function stageOpen(): void;
/** @stagemodelonly [since 9 - 11] */
declare function stageExpired(): void;
/** @systemapi [since 12] */
declare function systemOpen(): void;
/** @systemapi [since 9 - 11] */
declare function systemExpired(): void;
/** @test [since 12] */
declare function testOpen(): void;
/** @test [since 9 - 11] */
declare function testExpired(): void;
"#;
    let source = r#"
faOpen();
faExpired();
stageOpen();
stageExpired();
systemOpen();
systemExpired();
testOpen();
testExpired();
"#;
    let stage = sdk_diagnostics(declarations, source, |_, _, options| {
        options.oh_compile_mode = "moduleJson".into();
        options.compile_sdk_version = Some(17.0);
    });
    assert_eq!(
        stage,
        vec![
            (
                ERROR,
                "11706008#This API is used only in FA Mode, but the current Mode is Stage.".into(),
            ),
            (WARNING, "'systemOpen' is system api".into()),
            (WARNING, "'testOpen' can only be used for testing directories ".into(),),
        ]
    );

    let fa = sdk_diagnostics(declarations, source, |_, _, options| {
        options.oh_compile_mode = "jsbundle".into();
        options.compile_sdk_version = Some(17.0);
    });
    assert_eq!(
        fa,
        vec![
            (
                ERROR,
                "11706009#This API is used only in Stage Mode, but the current Mode is FA.".into(),
            ),
            (WARNING, "'systemOpen' is system api".into()),
            (WARNING, "'testOpen' can only be used for testing directories ".into(),),
        ]
    );
}
