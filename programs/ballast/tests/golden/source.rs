//! The program's source, read for what the references show: doc comments, the layouts of
//! structs, the values of enumerations and of constants.
//!
//! Every file the program compiles is parsed once: `lib.rs` and the files of the modules it
//! declares, but not the modules it declares for tests only. Items are found by name, a type's
//! own functions and constants as `Type::name`, and a name defined in two files is an error
//! where it is looked up, unless the file is named too ([`Source::doc_in`]). A layout is checked against the size of the Rust type it describes,
//! so a reference cannot show bytes the program does not have.

use std::collections::BTreeMap;
use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use ballast_program::state::pod::{PodI64, PodU16, PodU32, PodU64};
use pinocchio::pubkey::Pubkey;
use syn::{
    Attribute, Expr, ExprLit, ExprRange, Fields, ImplItem, Item, ItemImpl, ItemMod, Lit, Meta,
    RangeLimits, Type,
};

/// The program's source, parsed.
pub(crate) static SOURCE: LazyLock<Source> = LazyLock::new(Source::read);

/// Types a layout shows as they are, without fields of their own: the name in the source, the
/// name a reader knows, and the size.
const SCALARS: [(&str, &str, usize); 6] = [
    ("u8", "u8", size_of::<u8>()),
    ("PodU16", "u16", size_of::<PodU16>()),
    ("PodU32", "u32", size_of::<PodU32>()),
    ("PodU64", "u64", size_of::<PodU64>()),
    ("PodI64", "i64", size_of::<PodI64>()),
    ("Pubkey", "pubkey", size_of::<Pubkey>()),
];

/// The structs, enumerations, constants and functions of the program, and the functions and
/// constants of its types, with their docs.
pub(crate) struct Source {
    /// The doc of each module, by its file's path from `src/`.
    modules: BTreeMap<String, String>,
    /// What each name is defined as, once per file that defines it: an item's name, or
    /// `Type::name` for a function or a constant of a type.
    items: BTreeMap<String, Vec<Definition>>,
}

/// A struct, an enumeration, a constant or a function.
struct Definition {
    /// The file, from `src/`.
    file: String,
    doc: String,
    kind: Kind,
}

enum Kind {
    Struct(Vec<FieldDefinition>),
    Enum(Vec<Variant>),
    /// A constant, with its value if the reference can read it.
    Constant(Option<Value>),
    /// A function, of which only the doc is read.
    Function,
}

/// The value of a constant, where its expression is literal.
#[derive(Clone, Copy)]
enum Value {
    /// An integer literal, in any base.
    Integer(u64),
    /// `start..end` of integer literals: from `start`, up to but not including `end`.
    Range(u64, u64),
}

/// A field as its struct declares it.
struct FieldDefinition {
    name: String,
    ty: TypeName,
    doc: String,
}

/// A field's type, as far as a layout needs it.
enum TypeName {
    /// A type by the last segment of its path.
    Named(String),
    /// `[u8; N]`, with `N` a literal or a constant's name.
    Bytes(Length),
    /// `[T; N]` of another type `T`, by the last segment of its path.
    Array(String, Length),
    /// A type no layout holds.
    Other,
}

enum Length {
    Literal(u64),
    Constant(String),
}

/// A variant of an enumeration.
pub(crate) struct Variant {
    pub(crate) name: String,
    /// Its discriminant: the one it is given, or one more than the variant before it.
    pub(crate) value: u64,
    pub(crate) doc: String,
}

/// A field of a layout, at its offset from the layout's first byte.
pub(crate) struct Field {
    /// Its name, after the names of the structs it is in: `settings.mode`.
    pub(crate) path: String,
    pub(crate) offset: usize,
    pub(crate) size: usize,
    pub(crate) ty: FieldType,
    pub(crate) doc: String,
}

/// A field's type as a reader of the bytes sees it.
pub(crate) enum FieldType {
    /// An integer, little-endian, or a public key.
    Scalar(&'static str),
    /// Bytes read as they are.
    Bytes,
    /// A struct, whose fields follow it in the layout.
    Struct(String),
    /// An array of a struct or a scalar, whose elements follow it in the layout.
    Array(String, usize),
}

impl fmt::Display for FieldType {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Scalar(name) => f.write_str(name),
            Self::Bytes => f.write_str("bytes"),
            Self::Struct(name) => write!(f, "`{name}`"),
            Self::Array(name, length) => write!(f, "`{name}` × {length}"),
        }
    }
}

impl Source {
    /// Parses `lib.rs` and the file of each module it declares, down the tree.
    fn read() -> Self {
        let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut source = Self {
            modules: BTreeMap::new(),
            items: BTreeMap::new(),
        };
        let mut files = vec![PathBuf::from("lib.rs")];
        while let Some(path) = files.pop() {
            let file = path.to_string_lossy().replace('\\', "/");
            let text = fs::read_to_string(src.join(&path))
                .unwrap_or_else(|error| panic!("src/{file}: {error}"));
            let parsed = syn::parse_file(&text).unwrap_or_else(|error| panic!("{file}: {error}"));
            source.modules.insert(file.clone(), doc(&parsed.attrs));
            for item in parsed.items {
                if let Item::Mod(module) = &item
                    && let Some(child) = module_file(&src, &path, module)
                {
                    files.push(child);
                }
                if let Item::Impl(block) = &item {
                    for (name, definition) in members(&file, block) {
                        source.items.entry(name).or_default().push(definition);
                    }
                }
                if let Some((name, definition)) = definition(&file, item) {
                    source.items.entry(name).or_default().push(definition);
                }
            }
        }
        source
    }

    /// The doc of the module in `file`, a path from `src/`.
    pub(crate) fn module(&self, file: &str) -> &str {
        self.modules
            .get(file)
            .unwrap_or_else(|| panic!("src/{file} is not a file of the program"))
    }

    /// The doc of the struct, enumeration, constant or function `name`.
    pub(crate) fn doc(&self, name: &str) -> &str {
        &self.definition(name).doc
    }

    /// The doc of `name` as the file `file`, a path from `src/`, defines it: for a name more
    /// than one file defines, such as a function of the same name in two modules.
    pub(crate) fn doc_in(&self, file: &str, name: &str) -> &str {
        self.items
            .get(name)
            .and_then(|definitions| {
                definitions
                    .iter()
                    .find(|definition| definition.file == file)
            })
            .map_or_else(
                || panic!("src/{file} defines no {name}"),
                |definition| definition.doc.as_str(),
            )
    }

    /// The doc of the field `field` of the struct `name`.
    pub(crate) fn field_doc(&self, name: &str, field: &str) -> &str {
        let Kind::Struct(fields) = &self.definition(name).kind else {
            panic!("{name} is not a struct with named fields");
        };
        fields
            .iter()
            .find(|definition| definition.name == field)
            .map_or_else(
                || panic!("{name} has no field {field}"),
                |definition| definition.doc.as_str(),
            )
    }

    /// Every enumeration of the program: its name, the file that declares it and its variants.
    pub(crate) fn enumerations(&self) -> impl Iterator<Item = (&str, &str, &[Variant])> {
        self.items.iter().flat_map(|(name, definitions)| {
            definitions
                .iter()
                .filter_map(move |definition| match &definition.kind {
                    Kind::Enum(variants) => {
                        Some((name.as_str(), definition.file.as_str(), variants.as_slice()))
                    }
                    _ => None,
                })
        })
    }

    /// The variants of the enumeration `name`.
    pub(crate) fn variants(&self, name: &str) -> &[Variant] {
        match &self.definition(name).kind {
            Kind::Enum(variants) => variants,
            _ => panic!("{name} is not an enumeration"),
        }
    }

    /// The value of the constant `name`, an integer literal.
    pub(crate) fn constant(&self, name: &str) -> u64 {
        match self.definition(name).kind {
            Kind::Constant(Some(Value::Integer(value))) => value,
            _ => panic!("{name} is not a constant with an integer literal"),
        }
    }

    /// The bounds of the constant `name`, a range `start..end` of integer literals.
    pub(crate) fn range(&self, name: &str) -> (u64, u64) {
        match self.definition(name).kind {
            Kind::Constant(Some(Value::Range(start, end))) => (start, end),
            _ => panic!("{name} is not a constant with a range of integer literals"),
        }
    }

    /// The layout of the struct `name`, which must be `size` bytes: its fields in order, each
    /// struct among them followed by its own fields.
    pub(crate) fn layout(&self, name: &str, size: usize) -> Vec<Field> {
        let mut fields = Vec::new();
        let end = self.expand(name, 0, "", &mut fields);
        assert_eq!(
            end, size,
            "{name} is {end} bytes as its source declares it, {size} as the type"
        );
        fields
    }

    /// Appends the fields of the struct `name` from `offset`, their names after `prefix`, and
    /// returns the offset after its last byte.
    fn expand(&self, name: &str, offset: usize, prefix: &str, fields: &mut Vec<Field>) -> usize {
        let Kind::Struct(definitions) = &self.definition(name).kind else {
            panic!("{name} is not a struct with named fields");
        };
        let mut offset = offset;
        for definition in definitions {
            let path = format!("{prefix}{}", definition.name);
            let at = fields.len();
            fields.push(Field {
                path: path.clone(),
                offset,
                size: 0,
                ty: FieldType::Bytes,
                doc: definition.doc.clone(),
            });
            let end = match &definition.ty {
                TypeName::Named(ty) => {
                    let (ty, end) = self.value(ty, offset, &path, fields);
                    fields[at].ty = ty;
                    end
                }
                TypeName::Bytes(length) => offset + self.length(length),
                TypeName::Array(ty, length) => {
                    let length = self.length(length);
                    fields[at].ty = FieldType::Array(ty.clone(), length);
                    let mut end = offset;
                    for index in 0..length {
                        let element = format!("{path}[{index}]");
                        let at = fields.len();
                        fields.push(Field {
                            path: element.clone(),
                            offset: end,
                            size: 0,
                            ty: FieldType::Bytes,
                            doc: self.element_doc(ty),
                        });
                        let (ty, next) = self.value(ty, end, &element, fields);
                        fields[at].ty = ty;
                        fields[at].size = next - end;
                        end = next;
                    }
                    end
                }
                TypeName::Other => panic!("{name}.{}: a type no layout holds", definition.name),
            };
            fields[at].size = end - offset;
            offset = end;
        }
        offset
    }

    /// The doc an element of an array of `ty` shows: the struct's, none for a scalar.
    fn element_doc(&self, ty: &str) -> String {
        if SCALARS.iter().any(|(name, ..)| *name == ty) {
            String::new()
        } else {
            self.definition(ty).doc.clone()
        }
    }

    /// A value of type `ty` at `offset`, named `path`: a scalar, or a struct whose fields it
    /// appends. Returns its type and the offset after its last byte.
    fn value(
        &self,
        ty: &str,
        offset: usize,
        path: &str,
        fields: &mut Vec<Field>,
    ) -> (FieldType, usize) {
        match SCALARS.iter().find(|(name, ..)| *name == ty) {
            Some(&(_, scalar, size)) => (FieldType::Scalar(scalar), offset + size),
            None => (
                FieldType::Struct(ty.to_owned()),
                self.expand(ty, offset, &format!("{path}."), fields),
            ),
        }
    }

    fn length(&self, length: &Length) -> usize {
        let value = match length {
            Length::Literal(value) => *value,
            Length::Constant(name) => self.constant(name),
        };
        usize::try_from(value).unwrap()
    }

    fn definition(&self, name: &str) -> &Definition {
        match self.items.get(name).map(Vec::as_slice) {
            Some([definition]) => definition,
            Some(definitions) => {
                let files: Vec<&str> = definitions.iter().map(|d| d.file.as_str()).collect();
                panic!("{name} is defined in more than one file: {files:?}")
            }
            None => panic!(
                "{name} is not a struct, an enumeration, a constant or a function of the program"
            ),
        }
    }
}

/// The file of `module`, declared in `parent`, if the program compiles it: a module with its
/// items inline has no file of its own, and one declared for tests only is not the program.
/// Paths are from `src/`.
fn module_file(src: &Path, parent: &Path, module: &ItemMod) -> Option<PathBuf> {
    let attribute = |name: &str| module.attrs.iter().any(|attr| attr.path().is_ident(name));
    assert!(
        !attribute("path"),
        "{}: mod {} names its file with #[path], which the reference does not follow",
        parent.display(),
        module.ident
    );
    let for_tests = module.attrs.iter().any(|attr| {
        matches!(&attr.meta, Meta::List(list)
            if list.path.is_ident("cfg") && list.tokens.to_string() == "test")
    });
    if module.content.is_some() || for_tests {
        return None;
    }
    // The children of `lib.rs` and of a `mod.rs` sit beside it; those of `name.rs`, in `name/`.
    let dir = match parent.file_name().and_then(|name| name.to_str()) {
        Some("lib.rs" | "mod.rs") => parent.parent().map(Path::to_path_buf).unwrap_or_default(),
        _ => parent.with_extension(""),
    };
    let name = module.ident.to_string();
    let flat = dir.join(format!("{name}.rs"));
    Some(if src.join(&flat).is_file() {
        flat
    } else {
        dir.join(name).join("mod.rs")
    })
}

/// The name and definition of `item`, if it is a struct, an enumeration, a constant or a
/// function at the top of its file. Items in inline modules, which are tests, are left out.
fn definition(file: &str, item: Item) -> Option<(String, Definition)> {
    let (ident, attrs, kind) = match item {
        Item::Struct(item) => {
            let fields = match &item.fields {
                Fields::Named(fields) => fields
                    .named
                    .iter()
                    .filter_map(|field| {
                        Some(FieldDefinition {
                            name: field.ident.as_ref()?.to_string(),
                            ty: type_name(&field.ty),
                            doc: doc(&field.attrs),
                        })
                    })
                    .collect(),
                _ => Vec::new(),
            };
            (item.ident, item.attrs, Kind::Struct(fields))
        }
        Item::Enum(item) => {
            let mut next = 0;
            let variants = item
                .variants
                .iter()
                .map(|variant| {
                    let value = variant
                        .discriminant
                        .as_ref()
                        .and_then(|(_, expr)| integer(expr))
                        .unwrap_or(next);
                    next = value + 1;
                    Variant {
                        name: variant.ident.to_string(),
                        value,
                        doc: doc(&variant.attrs),
                    }
                })
                .collect();
            (item.ident, item.attrs, Kind::Enum(variants))
        }
        Item::Const(item) => (item.ident, item.attrs, Kind::Constant(value(&item.expr))),
        Item::Fn(item) => (item.sig.ident, item.attrs, Kind::Function),
        _ => return None,
    };
    let definition = Definition {
        file: file.to_owned(),
        doc: doc(&attrs),
        kind,
    };
    Some((ident.to_string(), definition))
}

/// The functions and constants of `block`, if it implements its type itself rather than a
/// trait, each named `Type::name`.
fn members(file: &str, block: &ItemImpl) -> Vec<(String, Definition)> {
    let Type::Path(path) = &*block.self_ty else {
        return Vec::new();
    };
    let Some(ty) = path.path.segments.last().filter(|_| block.trait_.is_none()) else {
        return Vec::new();
    };
    block
        .items
        .iter()
        .filter_map(|member| {
            let (ident, attrs, kind) = match member {
                ImplItem::Fn(function) => (&function.sig.ident, &function.attrs, Kind::Function),
                ImplItem::Const(constant) => (
                    &constant.ident,
                    &constant.attrs,
                    Kind::Constant(value(&constant.expr)),
                ),
                _ => return None,
            };
            let definition = Definition {
                file: file.to_owned(),
                doc: doc(attrs),
                kind,
            };
            Some((format!("{}::{ident}", ty.ident), definition))
        })
        .collect()
}

fn type_name(ty: &Type) -> TypeName {
    match ty {
        Type::Path(path) if path.qself.is_none() => path
            .path
            .segments
            .last()
            .filter(|segment| segment.arguments.is_none())
            .map_or(TypeName::Other, |segment| {
                TypeName::Named(segment.ident.to_string())
            }),
        Type::Array(array) => {
            let length = match &array.len {
                Expr::Path(path) => path
                    .path
                    .segments
                    .last()
                    .map(|segment| Length::Constant(segment.ident.to_string())),
                len => integer(len).map(Length::Literal),
            };
            match (type_name(&array.elem), length) {
                (TypeName::Named(element), Some(length)) if element == "u8" => {
                    TypeName::Bytes(length)
                }
                (TypeName::Named(element), Some(length)) => TypeName::Array(element, length),
                _ => TypeName::Other,
            }
        }
        _ => TypeName::Other,
    }
}

/// The value of a constant's expression, if it is an integer literal or a half-open range of
/// them.
fn value(expr: &Expr) -> Option<Value> {
    match expr {
        Expr::Range(ExprRange {
            start: Some(start),
            limits: RangeLimits::HalfOpen(_),
            end: Some(end),
            ..
        }) => Some(Value::Range(integer(start)?, integer(end)?)),
        expr => integer(expr).map(Value::Integer),
    }
}

/// The value of an integer literal, in any base.
fn integer(expr: &Expr) -> Option<u64> {
    match expr {
        Expr::Lit(ExprLit {
            lit: Lit::Int(int), ..
        }) => int.base10_parse().ok(),
        _ => None,
    }
}

/// The doc comment of an item: its lines, each without the space after `///`.
fn doc(attrs: &[Attribute]) -> String {
    let lines: Vec<String> = attrs
        .iter()
        .filter_map(|attr| match &attr.meta {
            Meta::NameValue(pair) if pair.path.is_ident("doc") => match &pair.value {
                Expr::Lit(ExprLit {
                    lit: Lit::Str(text),
                    ..
                }) => Some(text.value()),
                _ => None,
            },
            _ => None,
        })
        .map(|line| {
            line.strip_prefix(' ')
                .map_or_else(|| line.clone(), str::to_owned)
        })
        .collect();
    lines.join("\n").trim().to_owned()
}
