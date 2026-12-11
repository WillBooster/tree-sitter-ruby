use std::{
    env,
    path::{Path, PathBuf},
    process::Command,
};

const ENABLE: &str = "TREE_SITTER_NATIVE_PGO";
const PROFDATA: &str = "LLVM_PROFDATA";

pub fn add_objects(
    config: &mut cc::Build,
    sources: &[PathBuf],
    optimization: &str,
    profile: &Path,
) -> bool {
    println!("cargo:rerun-if-env-changed={ENABLE}");
    println!("cargo:rerun-if-env-changed={PROFDATA}");
    let required = env::var(ENABLE).as_deref() == Ok("1");
    if env::var(ENABLE).as_deref() == Ok("0") || !eligible() {
        return false;
    }

    let target = env::var("TARGET").unwrap();
    if has_target_env("CFLAGS", &target) {
        assert!(
            !required,
            "{ENABLE}=1 cannot be combined with custom CFLAGS"
        );
        return false;
    }
    let Some(clang) = clang_config(config, &target) else {
        assert!(!required, "{ENABLE}=1 requires Clang");
        return false;
    };

    println!("cargo:rerun-if-changed={}", profile.display());
    match compile_objects(clang, sources, optimization, profile) {
        Ok(objects) => {
            config.objects(objects);
            true
        }
        Err(error) => {
            assert!(!required, "Native grammar PGO: {error}");
            println!(
                "cargo:warning=Native grammar PGO unavailable; using the standard build: {error}"
            );
            false
        }
    }
}

fn eligible() -> bool {
    env::var("HOST").unwrap() == env::var("TARGET").unwrap()
        && matches!(
            env::var("CARGO_CFG_TARGET_OS").as_deref(),
            Ok("macos" | "linux")
        )
        && matches!(env::var("OPT_LEVEL").as_deref(), Ok("2" | "3"))
        && env::var_os("CARGO_CFG_DEBUG_ASSERTIONS").is_none()
}

fn clang_config(config: &cc::Build, target: &str) -> Option<cc::Build> {
    let mut config = config.clone();
    let mut compiler = config.get_compiler();
    if !compiler.is_like_clang() && !has_target_env("CC", target) {
        config.compiler("clang");
        compiler = config.try_get_compiler().ok()?;
    }
    compiler.is_like_clang().then_some(config)
}

fn has_target_env(name: &str, target: &str) -> bool {
    let names = [
        name.to_owned(),
        format!("HOST_{name}"),
        format!("TARGET_{name}"),
        format!("{name}_{target}"),
        format!("{name}_{}", target.replace('-', "_")),
    ];
    for name in &names {
        println!("cargo:rerun-if-env-changed={name}");
    }
    names
        .iter()
        .any(|name| env::var_os(name).is_some_and(|value| !value.is_empty()))
}

fn compile_objects(
    mut config: cc::Build,
    sources: &[PathBuf],
    optimization: &str,
    profile: &Path,
) -> Result<Vec<PathBuf>, String> {
    let out_dir = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let name = profile.file_stem().unwrap().to_str().unwrap();
    let indexed = out_dir.join(format!("{name}.profdata"));
    run(profdata_command(&config.get_compiler())
        .args(["merge", "-o"])
        .arg(&indexed)
        .arg(profile))?;

    config
        .opt_level_str(optimization)
        .flag(format!("-fprofile-instr-use={}", indexed.display()));
    let compiler = config.get_compiler();
    let mut objects = Vec::new();
    for (index, source) in sources.iter().enumerate() {
        let object = out_dir.join(format!("{name}-{index}.o"));
        run(compiler
            .to_command()
            .arg("-c")
            .arg(source)
            .arg("-o")
            .arg(&object))?;
        objects.push(object);
    }
    Ok(objects)
}

fn profdata_command(compiler: &cc::Tool) -> Command {
    if let Some(path) = env::var_os(PROFDATA) {
        return Command::new(path);
    }
    let compiler_path = compiler.path();
    let resolved = if compiler_path.is_absolute() {
        compiler_path.to_path_buf()
    } else {
        env::var_os("PATH")
            .and_then(|paths| {
                env::split_paths(&paths)
                    .map(|dir| dir.join(compiler_path))
                    .find(|path| path.is_file())
            })
            .unwrap_or_else(|| compiler_path.to_path_buf())
    };
    let path = resolved.canonicalize().unwrap_or(resolved);
    let sibling = path.with_file_name("llvm-profdata");
    if sibling.is_file() {
        return Command::new(sibling);
    }
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        let mut command = Command::new("xcrun");
        command.arg("llvm-profdata");
        return command;
    }
    Command::new("llvm-profdata")
}

fn run(command: &mut Command) -> Result<(), String> {
    let output = command
        .output()
        .map_err(|error| format!("{command:?}: {error}"))?;
    if output.status.success() {
        if !output.stderr.is_empty() {
            eprintln!("{}", String::from_utf8_lossy(&output.stderr));
        }
        Ok(())
    } else {
        Err(format!(
            "{command:?} exited with {}: {}",
            output.status,
            String::from_utf8_lossy(&output.stderr).replace('\n', " ")
        ))
    }
}
